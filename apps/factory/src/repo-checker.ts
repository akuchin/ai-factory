import { type PrChecksMode, type RepoCheck, resolvePipeline } from '@ai-factory/shared';
import { type AuthorsMode, type Config, permittedAgents, pipelineLayers } from './config';
import { envNotSetMessage } from './env';
import { startReloadTimer } from './reload-timer';
import type { ConfigHolder } from './config-holder';
import type { Store } from './db/store';
import type { GitHubAuth } from './github/auth';
import type { CodeHost, Probe } from './github/code-host';
import type { CiPermission } from './github/github';
import type { JiraSettings } from './jira/settings';
import type { Tracker } from './tracker/tracker';
import { mergePipeline, repoMcpServers, tryBuildPipeline } from './pipeline/load';
import { grantedSecrets, repoSecrets, secretSourceProblem } from './secrets';
import { errorMessage, httpStatus, log } from './util';

interface RepoCheckerDeps {
  holder: ConfigHolder;
  store: Pick<Store, 'setRepoChecks'>;
  tracker: Tracker;
  codeHost: CodeHost;
  agentNames: () => string[];
  diagnose?: typeof diagnoseRepository;
}

export class RepoChecker {
  private current: Promise<void> | null = null;
  private stopTimer: (() => void) | null = null;
  private readonly warned = new Set<string>();

  constructor(private readonly deps: RepoCheckerDeps) {
    deps.holder.onReplace(() => this.warned.clear());
  }

  start(): void {
    this.stop();
    void this.checkAll();
    this.stopTimer = startReloadTimer(
      this.deps.holder,
      (c) => c.checkIntervalSeconds,
      () => void this.checkAll(),
    );
  }

  stop(): void {
    this.stopTimer?.();
    this.stopTimer = null;
  }

  async checkRepos(repos: string[]): Promise<void> {
    await this.current?.catch(() => undefined);
    return this.checkAll(repos);
  }

  checkAll(only?: string[]): Promise<void> {
    if (this.current) return this.current;
    const p: Promise<void> = this.run(only).finally(() => {
      if (this.current === p) this.current = null;
    });
    this.current = p;
    return p;
  }

  private warnPublicAny(repo: string, authors: AuthorsMode, isPrivate: boolean): void {
    if (authors !== 'any' || isPrivate || this.warned.has(repo)) return;
    this.warned.add(repo);
    log(
      'checks',
      `${repo}: authors: any on a public repository. Each person can write a comment that goes to the agent, and the author can change the issue text after the label.`,
    );
  }

  private async run(only?: string[]): Promise<void> {
    const { store, tracker, codeHost, agentNames, diagnose } = this.deps;
    const config = this.deps.holder.current();
    for (const r of config.repositories) {
      if (only && !only.includes(r.repo)) continue;
      try {
        await store.setRepoChecks(
          r.repo,
          await checkRepository({ tracker, codeHost, agentNames, diagnose }, config, r, (isPrivate) =>
            this.warnPublicAny(r.repo, r.authors, isPrivate),
          ),
        );
      } catch (err) {
        log('checks', `${r.repo}: ${errorMessage(err)}`);
      }
    }
  }
}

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
    status: problems.length ? 'fail' : 'ok',
    detail: problems.length ? problems.join(' ') : `Available: ${names.join(', ')}.`,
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
  const built: { prChecks: PrChecksMode | null } = { prChecks: null };
  const checks = await diagnose(
    { tracker, codeHost },
    r,
    async (text, read) => {
      const tried = await tryBuildPipeline(text, {
        layers: pipelineLayers(config, r),
        limits: r.pipelineLimits,
        agents: agentNames(),
        permittedAgents: permittedAgents(config, r, agentNames()),
        readFile: read,
        source: 'check',
        grantedSecrets: grantedSecrets(config, r),
        mcpServers: repoMcpServers(config.mcpServers, r.mcp),
      });
      if (tried.ok) built.prChecks = resolvePipeline(tried.pipeline).prChecks;
      return tried.ok ? null : tried.error;
    },
    r.with,
    onVisibility,
  );
  const prChecks = built.prChecks ?? layerPrChecks(config, r);
  const ci = prChecks !== 'off' && checks[0]?.status === 'ok' ? [await checkCiRead(codeHost, r)] : [];
  const secrets = checkSecrets(config, r, processEnv);
  return ci.length || secrets ? [...checks, ...ci, ...(secrets ? [secrets] : [])] : checks;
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

async function checkCiRead(github: CodeHost, r: RepoTarget): Promise<RepoCheck> {
  const check: RepoCheck = {
    id: 'ci_read',
    title: 'Read access to the CI checks',
    status: 'ok',
    detail: 'The checks, the Actions logs, and the commit statuses can be read.',
  };
  let missing: CiPermission[];
  if (r.auth.kind === 'app') {
    const inst = await github.probeInstallation(r.repo, r.auth);
    if (!inst.ok) {
      check.status = 'unknown';
      check.detail = inst.message;
      return check;
    }
    const granted = (key: string) => ['read', 'write'].includes(inst.value.permissions[key] ?? '');
    missing = (Object.keys(CI_PERMISSIONS) as CiPermission[]).filter((p) => !granted(p));
  } else {
    const probe = await github.probeCiRead(r);
    if (!probe.ok) {
      check.status = 'fail';
      check.detail = `Cannot read the CI checks: ${probe.message}`;
      return check;
    }
    missing = probe.value.forbidden;
  }
  if (missing.length) {
    check.status = 'fail';
    check.detail = `The ${r.auth.kind === 'app' ? 'App' : 'token'} needs the permissions ${missing.map((p) => `**${CI_PERMISSIONS[p]}**`).join(', ')}.`;
  }
  return check;
}

type RepoRef = { repo: string; auth: GitHubAuth; branch?: string | null };
type RepoTarget = RepoRef & { label: string; authors: AuthorsMode; jira?: JiraSettings };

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

async function checkApp(
  github: CodeHost,
  repo: string,
  auth: Extract<GitHubAuth, { kind: 'app' }>,
  valid: RepoCheck,
  access: RepoCheck,
): Promise<boolean> {
  const app = await github.probeApp(auth);
  if (!app.ok) {
    valid.status = 'fail';
    valid.detail =
      app.status === 401
        ? `GitHub refused the App key (401). Check ${auth.appIdEnv} and ${auth.privateKeyEnv}.`
        : app.message;
    return false;
  }
  const { slug } = app.value;
  valid.status = 'ok';
  valid.detail = `App ${slug}.`;
  const inst = await github.probeInstallation(repo, auth);
  if (!inst.ok) {
    access.status = 'fail';
    access.detail =
      inst.status === 404
        ? `The App ${slug} is not installed on ${repo}. Install it: https://github.com/apps/${slug}/installations/new`
        : inst.message;
    return false;
  }
  const problem = appPermissionProblem(github.write, inst.value.permissions);
  if (problem) {
    access.status = 'fail';
    access.detail = `${problem} Change the permissions of the App ${slug}, then accept them in the installation.`;
  }
  return true;
}

async function checkWith(github: CodeHost, withRepos: RepoRef[], main: RepoTarget): Promise<RepoCheck> {
  const check: RepoCheck = {
    id: 'with_access',
    title: 'GitHub access to the "with" repositories',
    status: 'ok',
    detail: '',
  };
  const lines: string[] = [];
  for (const w of withRepos) {
    const missing = github.missingEnv(w.auth);
    if (missing) {
      check.status = 'fail';
      lines.push(`${w.repo}: ${envNotSetMessage(missing).replace(/^T/, 't')}`);
      continue;
    }
    const notFound = 'not found, or the token has no access';
    const repo = await github.probeRepository(w);
    if (!repo.ok) {
      check.status = 'fail';
      lines.push(`${w.repo}: ${failText(repo, notFound)}.`);
      continue;
    }
    let push = repo.value.push;
    if (w.auth.kind === 'app') {
      const inst = await github.probeInstallation(w.repo, w.auth);
      if (!inst.ok) {
        check.status = 'fail';
        lines.push(`${w.repo}: ${failText(inst, notFound)}.`);
        continue;
      }
      push = inst.value.permissions.contents === 'write';
    }
    if (github.write && push === false) check.status = 'fail';
    const prs = await prAccessProblem(github, w);
    if (prs) check.status = 'fail';
    const missingBranch =
      w.branch && !(await github.branchExists({ ...w, label: main.label, authors: main.authors }, w.branch));
    if (missingBranch) check.status = 'fail';
    lines.push(
      `${w.repo}: ${push === false ? 'read only' : 'access'}.${prs ? ` ${prs}` : ''}${missingBranch ? ` ${w.repo}: the branch ${w.branch} does not exist.` : ''}`,
    );
  }
  check.detail = lines.join(' ');
  return check;
}

export async function diagnoseRepository(
  { tracker, codeHost: github }: { tracker: Tracker; codeHost: CodeHost },
  r: RepoTarget,
  validatePipeline?: (text: string, read: (path: string) => Promise<string | null>) => Promise<string | null>,
  withRepos: RepoRef[] = [],
  onVisibility?: (isPrivate: boolean) => void,
): Promise<RepoCheck[]> {
  const app = r.auth.kind === 'app';
  const checks: RepoCheck[] = [
    { id: 'token_valid', title: app ? 'The App key is valid' : 'The token is valid', status: 'unknown', detail: '' },
    {
      id: 'token_access',
      title: app ? 'The App is installed on the repository' : 'The token has access to the repository',
      status: 'unknown',
      detail: '',
    },
    r.jira
      ? { id: 'jira', title: 'Jira', status: 'unknown', detail: '' }
      : { id: 'label_exists', title: `The label "${r.label}" exists`, status: 'unknown', detail: '' },
    { id: 'config_folder', title: 'The .ai-factory/ folder and pipeline.yaml', status: 'unknown', detail: '' },
  ];
  const [valid, access, label, folder] = checks as [RepoCheck, RepoCheck, RepoCheck, RepoCheck];

  const missing = github.missingEnv(r.auth);
  if (missing) {
    valid.status = 'fail';
    valid.detail = envNotSetMessage(missing);
    return checks;
  }

  if (r.auth.kind === 'app') {
    if (!(await checkApp(github, r.repo, r.auth, valid, access))) return checks;
  } else {
    const user = await github.probeUser(r);
    if (user.ok) {
      valid.status = 'ok';
      valid.detail = `Token of ${user.value.login}.`;
    } else if (user.status === 401) {
      valid.status = 'fail';
      valid.detail = 'GitHub refused the token (401).';
      return checks;
    } else {
      valid.status = user.status === 403 ? 'ok' : 'fail';
      valid.detail = user.status === 403 ? 'The token works, but it cannot read the user.' : user.message;
    }
  }

  const repo = await github.probeRepository(r, { readIssues: true });
  if (!repo.ok) {
    access.status = 'fail';
    access.detail = failText(repo, 'The repository is not found or the token has no access.');
    return checks;
  }
  onVisibility?.(repo.value.isPrivate);
  const appProblem = access.status === 'fail' ? ` ${access.detail}` : '';
  access.status = appProblem ? 'fail' : 'ok';
  access.detail = `Access to ${repo.value.fullName} (${repo.value.isPrivate ? 'private' : 'public'}). Issues can be read.${appProblem}`;
  const prs = await prAccessProblem(github, r);
  if (prs) {
    access.status = 'fail';
    access.detail += ` ${prs}`;
  }

  const labelProbe = await tracker.probeTrigger(r);
  if (labelProbe.ok) {
    const notes = labelProbe.value?.notes ?? [];
    label.status = notes.length > 0 ? 'note' : 'ok';
    label.detail = r.jira ? ['Login, project, statuses, and transitions are correct.', ...notes].join(' ') : 'Found.';
  } else {
    label.status = 'fail';
    label.detail = failText(
      labelProbe,
      r.jira ? labelProbe.message : `Create the label "${r.label}" in the repository.`,
    );
  }

  await checkFolder(github, r, folder, validatePipeline);
  if (withRepos.length) checks.push(await checkWith(github, withRepos, r));
  return checks;
}

async function checkFolder(
  github: CodeHost,
  r: RepoTarget,
  folder: RepoCheck,
  validatePipeline?: (text: string, read: (path: string) => Promise<string | null>) => Promise<string | null>,
): Promise<void> {
  const found = await github.probeConfigFolder(r);
  if (!found.ok) return folderFailure(folder, found.status, found.message);
  folder.status = 'ok';
  folder.detail = found.value.entries === null ? 'Found.' : `${found.value.entries} entries on the default branch.`;
  try {
    const text = await found.value.read('.ai-factory/pipeline.yaml');
    if (text === null) {
      folder.status = 'note';
      folder.detail += ' No pipeline.yaml: the repository uses the default pipeline.';
    } else if (validatePipeline) {
      const error = await validatePipeline(text, found.value.read);
      if (error) {
        folder.status = 'fail';
        folder.detail = error;
      } else {
        folder.detail += ' pipeline.yaml is correct.';
      }
    }
  } catch (err) {
    folderFailure(folder, httpStatus(err), errorMessage(err));
  }
}

function folderFailure(folder: RepoCheck, status: number | undefined, message: string): void {
  if (status === 404) {
    folder.status = 'note';
    folder.detail = 'Not found. The repository uses the default pipeline.';
  } else {
    folder.status = 'fail';
    folder.detail = message;
  }
}
