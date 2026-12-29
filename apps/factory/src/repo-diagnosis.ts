import { type PrChecksMode, type RepoCheck, resolvePipeline } from '@ai-factory/shared';
import { type Config, pipelineLayers } from './config';
import type { RepoRef, RepoSettings } from './config/repo-settings';
import { envNotSetMessage } from './env';
import type { GitHubAuth } from './github/auth';
import type { CiPermission, CodeHost } from './code-host/code-host';
import type { Probe } from './net/probe';
import { mergePipeline } from './pipeline/load';
import { buildRepoPipeline } from './pipeline/repo-pipeline';
import { repoSecrets, secretSourceProblem } from './secrets';
import type { Tracker } from './tracker/tracker';
import { errorMessage, httpStatus } from './util';

type Outcome = Pick<RepoCheck, 'status' | 'detail'>;
type Outcomes = Partial<Record<RepoCheck['id'], Outcome>>;
type ReadFile = (path: string) => Promise<string | null>;
type ValidatePipeline = (text: string, read: ReadFile) => Promise<string | null>;

const ok = (detail: string): Outcome => ({ status: 'ok', detail });
const note = (detail: string): Outcome => ({ status: 'note', detail });
const fail = (detail: string): Outcome => ({ status: 'fail', detail });
const unknown = (detail = ''): Outcome => ({ status: 'unknown', detail });

function checkSecrets(
  config: Config,
  r: Config['repositories'][number],
  processEnv: NodeJS.ProcessEnv,
): RepoCheck | null {
  const names = repoSecrets(config, r);
  if (names.length === 0) return null;
  const problems = names.flatMap((n) => secretSourceProblem(config, n, processEnv) ?? []);
  return {
    id: 'secrets',
    title: 'The secrets of the factory are available',
    ...(problems.length ? fail(problems.join(' ')) : ok(`Available: ${names.join(', ')}.`)),
  };
}

export async function checkRepository(
  deps: { tracker: Tracker; codeHost: CodeHost; agentNames: () => string[]; diagnose?: typeof diagnoseRepository },
  config: Config,
  r: Config['repositories'][number],
  onVisibility?: (isPrivate: boolean) => void,
  processEnv: NodeJS.ProcessEnv = process.env,
): Promise<RepoCheck[]> {
  const { tracker, codeHost, agentNames, diagnose = diagnoseRepository } = deps;
  const own: { prChecks?: PrChecksMode } = {};
  const checks = await diagnose(
    { tracker, codeHost },
    r,
    async (text, read) => {
      const tried = await buildRepoPipeline(config, r, agentNames(), { text, read });
      if (!tried.ok) return tried.error;
      own.prChecks = resolvePipeline(tried.pipeline).prChecks;
      return null;
    },
    r.with,
    onVisibility,
  );
  const readsCi = (own.prChecks ?? layerPrChecks(config, r)) !== 'off' && checks[0]?.status === 'ok';
  const ci = readsCi ? await checkCiRead(codeHost, r) : null;
  return [...checks, ci, checkSecrets(config, r, processEnv)].filter((c) => c !== null);
}

function layerPrChecks(config: Config, r: Config['repositories'][number]): PrChecksMode {
  try {
    return mergePipeline(pipelineLayers(config, r)).prChecks;
  } catch {
    return 'off';
  }
}

const CI_PERMISSIONS: Record<CiPermission, string> = {
  checks: 'Checks: Read',
  actions: 'Actions: Read',
  statuses: 'Commit statuses: Read',
};

async function checkCiRead(github: CodeHost, r: RepoSettings): Promise<RepoCheck> {
  return { id: 'ci_read', title: 'Read access to the CI checks', ...(await ciReadOutcome(github, r)) };
}

async function ciReadOutcome(github: CodeHost, r: RepoSettings): Promise<Outcome> {
  let missing: CiPermission[];
  if (r.auth.kind === 'app') {
    const inst = await github.probeInstallation(r.repo, r.auth);
    if (!inst.ok) return unknown(inst.message);
    const granted = (key: string) => ['read', 'write'].includes(inst.value.permissions[key] ?? '');
    missing = (Object.keys(CI_PERMISSIONS) as CiPermission[]).filter((p) => !granted(p));
  } else {
    const probe = await github.probeCiRead(r);
    if (!probe.ok) return fail(`Cannot read the CI checks: ${probe.message}`);
    missing = probe.value.forbidden;
  }
  if (missing.length === 0) return ok('The checks, the Actions logs, and the commit statuses can be read.');
  const names = missing.map((p) => `**${CI_PERMISSIONS[p]}**`).join(', ');
  return fail(`The ${r.auth.kind === 'app' ? 'App' : 'token'} needs the permissions ${names}.`);
}

const failText = (p: Extract<Probe<unknown>, { ok: false }>, notFound: string): string =>
  p.status === 404 ? notFound : p.message;

async function prAccessProblem(github: CodeHost, r: RepoRef): Promise<string | null> {
  if (!github.write) return null;
  const list = await github.probePullRequestList(r);
  if (list.ok) return null;
  return list.status === 403
    ? 'The token cannot read pull requests. Give it the permission "Pull requests: Read and write".'
    : `Cannot read pull requests: ${list.message}`;
}

function appPermissionProblem(write: boolean, permissions: Record<string, string>): string | null {
  const need = write ? ['write'] : ['read', 'write'];
  const names: Record<string, string> = { contents: 'Contents', issues: 'Issues', pull_requests: 'Pull requests' };
  const missing = Object.entries(names)
    .filter(([key]) => !need.includes(permissions[key] ?? ''))
    .map(([, name]) => `${name}: ${write ? 'Read and write' : 'Read'}`);
  return missing.length ? `The App needs the permissions ${missing.join(', ')}.` : null;
}

interface Login {
  valid: Outcome;
  accessProblem?: string;
  stop?: boolean;
}

async function checkApp(github: CodeHost, repo: string, auth: Extract<GitHubAuth, { kind: 'app' }>): Promise<Login> {
  const app = await github.probeApp(auth);
  if (!app.ok) {
    const refused = `GitHub refused the App key (401). Check ${auth.appIdEnv} and ${auth.privateKeyEnv}.`;
    return { valid: fail(app.status === 401 ? refused : app.message), stop: true };
  }
  const { slug } = app.value;
  const valid = ok(`App ${slug}.`);
  const inst = await github.probeInstallation(repo, auth);
  if (!inst.ok) {
    const notInstalled = `The App ${slug} is not installed on ${repo}. Install it: https://github.com/apps/${slug}/installations/new`;
    return { valid, accessProblem: failText(inst, notInstalled), stop: true };
  }
  const problem = appPermissionProblem(github.write, inst.value.permissions);
  if (!problem) return { valid };
  return {
    valid,
    accessProblem: `${problem} Change the permissions of the App ${slug}, then accept them in the installation.`,
  };
}

async function checkToken(github: CodeHost, r: RepoSettings): Promise<Login> {
  const user = await github.probeUser(r);
  if (user.ok) return { valid: ok(`Token of ${user.value.login}.`) };
  if (user.status === 401) return { valid: fail('GitHub refused the token (401).'), stop: true };
  return { valid: user.status === 403 ? ok('The token works, but it cannot read the user.') : fail(user.message) };
}

async function checkWithRepo(github: CodeHost, w: RepoRef, main: RepoSettings): Promise<{ ok: boolean; line: string }> {
  const missing = github.missingEnv(w.auth);
  if (missing) return { ok: false, line: `${w.repo}: ${envNotSetMessage(missing).replace(/^T/, 't')}` };
  const notFound = 'not found, or the token has no access';
  const repo = await github.probeRepository(w);
  if (!repo.ok) return { ok: false, line: `${w.repo}: ${failText(repo, notFound)}.` };
  let push = repo.value.push;
  if (w.auth.kind === 'app') {
    const inst = await github.probeInstallation(w.repo, w.auth);
    if (!inst.ok) return { ok: false, line: `${w.repo}: ${failText(inst, notFound)}.` };
    push = inst.value.permissions.contents === 'write';
  }
  const prs = await prAccessProblem(github, w);
  const branchMissing =
    !!w.branch && !(await github.branchExists({ ...w, label: main.label, authors: main.authors }, w.branch));
  return {
    ok: !(github.write && push === false) && !prs && !branchMissing,
    line: [
      `${w.repo}: ${push === false ? 'read only' : 'access'}.`,
      ...(prs ? [prs] : []),
      ...(branchMissing ? [`${w.repo}: the branch ${w.branch} does not exist.`] : []),
    ].join(' '),
  };
}

async function checkWith(github: CodeHost, withRepos: RepoRef[], main: RepoSettings): Promise<Outcome> {
  const results: Awaited<ReturnType<typeof checkWithRepo>>[] = [];
  for (const w of withRepos) results.push(await checkWithRepo(github, w, main));
  const detail = results.map((x) => x.line).join(' ');
  return results.every((x) => x.ok) ? ok(detail) : fail(detail);
}

async function checkTrigger(tracker: Tracker, r: RepoSettings): Promise<Outcome> {
  const probe = await tracker.probeTrigger(r);
  if (!probe.ok) {
    return fail(failText(probe, r.jira ? probe.message : `Create the label "${r.label}" in the repository.`));
  }
  const notes = probe.value?.notes ?? [];
  const detail = r.jira ? ['Login, project, statuses, and transitions are correct.', ...notes].join(' ') : 'Found.';
  return notes.length > 0 ? note(detail) : ok(detail);
}

async function checkFolder(github: CodeHost, r: RepoSettings, validate?: ValidatePipeline): Promise<Outcome> {
  const found = await github.probeConfigFolder(r);
  if (!found.ok) return folderFailure(found.status, found.message);
  const { entries, read } = found.value;
  const detail = entries === null ? 'Found.' : `${entries} entries on the default branch.`;
  try {
    const text = await read('.ai-factory/pipeline.yaml');
    if (text === null) return note(`${detail} No pipeline.yaml: the repository uses the default pipeline.`);
    if (!validate) return ok(detail);
    const error = await validate(text, read);
    return error ? fail(error) : ok(`${detail} pipeline.yaml is correct.`);
  } catch (err) {
    return folderFailure(httpStatus(err), errorMessage(err));
  }
}

const folderFailure = (status: number | undefined, message: string): Outcome =>
  status === 404 ? note('Not found. The repository uses the default pipeline.') : fail(message);

function withOutcomes(r: RepoSettings, found: Outcomes): RepoCheck[] {
  const app = r.auth.kind === 'app';
  const titles: [RepoCheck['id'], string][] = [
    ['token_valid', app ? 'The App key is valid' : 'The token is valid'],
    ['token_access', app ? 'The App is installed on the repository' : 'The token has access to the repository'],
    r.jira ? ['jira', 'Jira'] : ['label_exists', `The label "${r.label}" exists`],
    ['config_folder', 'The .ai-factory/ folder and pipeline.yaml'],
  ];
  if (found.with_access) titles.push(['with_access', 'GitHub access to the "with" repositories']);
  return titles.map(([id, title]) => ({ id, title, ...(found[id] ?? unknown()) }));
}

export async function diagnoseRepository(
  { tracker, codeHost: github }: { tracker: Tracker; codeHost: CodeHost },
  r: RepoSettings,
  validatePipeline?: ValidatePipeline,
  withRepos: RepoRef[] = [],
  onVisibility?: (isPrivate: boolean) => void,
): Promise<RepoCheck[]> {
  const missing = github.missingEnv(r.auth);
  if (missing) return withOutcomes(r, { token_valid: fail(envNotSetMessage(missing)) });

  const login = r.auth.kind === 'app' ? await checkApp(github, r.repo, r.auth) : await checkToken(github, r);
  const { valid: token_valid, accessProblem } = login;
  if (login.stop) {
    return withOutcomes(r, { token_valid, ...(accessProblem ? { token_access: fail(accessProblem) } : {}) });
  }

  const repo = await github.probeRepository(r, { readIssues: true });
  if (!repo.ok) {
    const token_access = fail(failText(repo, 'The repository is not found or the token has no access.'));
    return withOutcomes(r, { token_valid, token_access });
  }
  const { fullName, isPrivate } = repo.value;
  onVisibility?.(isPrivate);
  const problems = [accessProblem, await prAccessProblem(github, r)].filter((p) => !!p);
  const access = [`Access to ${fullName} (${isPrivate ? 'private' : 'public'}). Issues can be read.`, ...problems];

  return withOutcomes(r, {
    token_valid,
    token_access: problems.length ? fail(access.join(' ')) : ok(access.join(' ')),
    [r.jira ? 'jira' : 'label_exists']: await checkTrigger(tracker, r),
    config_folder: await checkFolder(github, r, validatePipeline),
    ...(withRepos.length ? { with_access: await checkWith(github, withRepos, r) } : {}),
  });
}
