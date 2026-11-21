import type { RepoCheck } from '@ai-factory/shared';
import { pipelineLayers } from './config';
import { envNotSetMessage } from './env';
import { startReloadTimer } from './reload-timer';
import type { ConfigHolder } from './config-holder';
import type { Store } from './db/store';
import type { GitHubAuth } from './github/auth';
import type { GitHubClient, Probe } from './github/client';
import { tryBuildPipeline } from './pipeline/load';
import { grantedSecrets } from './secrets';
import { errorMessage, httpStatus, log } from './util';

interface RepoCheckerDeps {
  holder: ConfigHolder;
  store: Pick<Store, 'setRepoChecks'>;
  github: GitHubClient;
  agentNames: string[];
  /** The tests replace the diagnostics. */
  diagnose?: typeof diagnoseRepository;
}

/** A call during a running check gets the promise of that check. */
export class RepoChecker {
  private current: Promise<void> | null = null;
  private stopTimer: (() => void) | null = null;

  constructor(private readonly deps: RepoCheckerDeps) {}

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
    // A running check can use the old config, so it ends first.
    await this.current?.catch(() => undefined);
    return this.checkAll(repos);
  }

  // Not async: the caller gets the same promise object as the running call.
  checkAll(only?: string[]): Promise<void> {
    if (this.current) return this.current;
    const p: Promise<void> = this.run(only).finally(() => {
      if (this.current === p) this.current = null;
    });
    this.current = p;
    return p;
  }

  private async run(only?: string[]): Promise<void> {
    const { store, github, agentNames, diagnose = diagnoseRepository } = this.deps;
    const config = this.deps.holder.current();
    for (const r of config.repositories) {
      if (only && !only.includes(r.repo)) continue;
      try {
        await store.setRepoChecks(
          r.repo,
          await diagnose(
            github,
            r,
            async (text, read) => {
              const built = await tryBuildPipeline(text, {
                layers: pipelineLayers(config, r),
                limits: r.pipelineLimits,
                agents: agentNames,
                readFile: read,
                source: 'check',
                grantedSecrets: grantedSecrets(config, r),
              });
              return built.ok ? null : built.error;
            },
            r.with,
          ),
        );
      } catch (err) {
        log('checks', `${r.repo}: ${errorMessage(err)}`);
      }
    }
  }
}

type RepoRef = { repo: string; auth: GitHubAuth };
type RepoTarget = RepoRef & { label: string };

const failText = (p: Extract<Probe<unknown>, { ok: false }>, notFound: string): string =>
  p.status === 404 ? notFound : p.message;

/**
 * With GitHub writes on, the PR step needs the permission "Pull requests" of the token.
 * A read of the PR list is the only check without a write.
 */
async function prAccessProblem(github: GitHubClient, r: RepoRef): Promise<string | null> {
  if (!github.write) return null;
  const list = await github.probePullRequestList(r);
  if (list.ok) return null;
  return list.status === 403
    ? 'The token cannot read pull requests. Give it the permission "Pull requests: Read and write".'
    : `Cannot read pull requests: ${list.message}`;
}

/** With GitHub writes off, the factory only reads, and read access is enough. */
function appPermissionProblem(write: boolean, permissions: Record<string, string>): string | null {
  const need = write ? ['write'] : ['read', 'write'];
  const names: Record<string, string> = { contents: 'Contents', issues: 'Issues', pull_requests: 'Pull requests' };
  const missing = Object.entries(names)
    .filter(([key]) => !need.includes(permissions[key] ?? ''))
    .map(([, name]) => `${name}: ${write ? 'Read and write' : 'Read'}`);
  return missing.length ? `The App needs the permissions ${missing.join(', ')}.` : null;
}

/** Returns false when the next checks cannot run. */
async function checkApp(
  github: GitHubClient,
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

async function checkWith(github: GitHubClient, withRepos: RepoRef[]): Promise<RepoCheck> {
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
    // An installation token has no user, so "permissions" of the repository are all false. The permissions
    // of the App are in its installation.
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
    lines.push(`${w.repo}: ${push === false ? 'read only' : 'access'}.${prs ? ` ${prs}` : ''}`);
  }
  check.detail = lines.join(' ');
  return check;
}

/** validatePipeline returns an error text, or null when pipeline.yaml is correct. */
export async function diagnoseRepository(
  github: GitHubClient,
  r: RepoTarget,
  validatePipeline?: (text: string, read: (path: string) => Promise<string | null>) => Promise<string | null>,
  withRepos: RepoRef[] = [],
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
    { id: 'label_exists', title: `The label "${r.label}" exists`, status: 'unknown', detail: '' },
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
      // Some tokens cannot read /user. The next check shows if the token works.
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
  // checkApp can find a missing permission before this check.
  const appProblem = access.status === 'fail' ? ` ${access.detail}` : '';
  access.status = appProblem ? 'fail' : 'ok';
  access.detail = `Access to ${repo.value.fullName} (${repo.value.isPrivate ? 'private' : 'public'}). Issues can be read.${appProblem}`;
  const prs = await prAccessProblem(github, r);
  if (prs) {
    access.status = 'fail';
    access.detail += ` ${prs}`;
  }

  const labelProbe = await github.probeLabel(r);
  if (labelProbe.ok) {
    label.status = 'ok';
    label.detail = 'Found.';
  } else {
    label.status = 'fail';
    label.detail = failText(labelProbe, `Create the label "${r.label}" in the repository.`);
  }

  await checkFolder(github, r, folder, validatePipeline);
  if (withRepos.length) checks.push(await checkWith(github, withRepos));
  return checks;
}

async function checkFolder(
  github: GitHubClient,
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
