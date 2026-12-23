import type { GitHubAuth } from '../github/auth';
import type { JiraSettings } from '../jira/settings';
import { mcpStepErrors, mergePipeline, PipelineError } from '../pipeline/load';
import { overLimits } from '../pipeline/schema';
import { overrideErrors } from './rules';
import { type FileConfig, WithPath } from './schema';
import { pipelineLayers } from './select';
import type { ConfigError, EnvironmentOverride, RepoConfig, WithRepoConfig } from './types';

type RepoItem = FileConfig['repositories'][number];
type Fail = (key: string, message: string) => void;

function resolveAuth(
  data: FileConfig,
  fail: Fail,
  key: string,
  repo: string,
  a: { tokenEnv?: string; app?: string },
): GitHubAuth | null {
  if (a.tokenEnv && a.app) {
    fail(key, `${repo} has "tokenEnv" and "app". Set only one.`);
    return null;
  }
  if (a.tokenEnv) return { kind: 'token', tokenEnv: a.tokenEnv };
  if (!a.app) return null;
  const app = data.github.apps[a.app];
  if (!app) {
    fail(key, `${repo} uses the app "${a.app}", but github.apps has no such app.`);
    return null;
  }
  return { kind: 'app', app: a.app, ...app };
}

function resolveJira(
  data: FileConfig,
  fail: Fail,
  key: string,
  repo: string,
  jira: NonNullable<RepoItem['jira']>,
  places: Map<string, string>,
): JiraSettings | undefined {
  const site = data.jira.sites[jira.site];
  if (!site) {
    fail(`${key}.jira.site`, `${repo} uses the Jira site "${jira.site}", but jira.sites has no such site.`);
    return undefined;
  }
  const filter = (jira.filter ?? '').trim();
  const place = `${jira.site}\n${jira.project.toLowerCase()}\n${filter}`;
  const first = places.get(place);
  if (first) fail(key, `${repo} and ${first} use the same Jira site, project, and filter. Set a different filter.`);
  places.set(place, repo);
  if (jira.statuses.trigger.toLowerCase() === jira.statuses.review.toLowerCase()) {
    fail(`${key}.jira.statuses`, `${repo} has the same status "${jira.statuses.trigger}" for trigger and review.`);
  }
  return { ...site, project: jira.project, ...(filter ? { filter } : {}), statuses: jira.statuses };
}

function resolveEnvironment(
  data: FileConfig,
  fail: Fail,
  key: string,
  repo: string,
  setting: RepoItem['environment'],
): Pick<RepoConfig, 'environment' | 'environmentOverride'> {
  const { name, tools, env } =
    typeof setting === 'string' ? { name: setting, tools: undefined, env: undefined } : (setting ?? {});
  const override: EnvironmentOverride | undefined = tools || env ? { tools: tools ?? {}, env: env ?? {} } : undefined;
  if (name && !data.environments[name]) {
    fail(`${key}.environment`, `the environment "${name}" of ${repo} does not exist.`);
  }
  if (name && override) {
    for (const m of overrideErrors(data, repo, name, override)) fail(`${key}.environment`, m);
  }
  return { ...(name ? { environment: name } : {}), ...(override ? { environmentOverride: override } : {}) };
}

function resolveWith(
  data: FileConfig,
  fail: Fail,
  key: string,
  r: Pick<RepoItem, 'repo' | 'with'>,
  auth: GitHubAuth | null,
): WithRepoConfig[] {
  const withRepos: WithRepoConfig[] = [];
  r.with.forEach((w, j) => {
    const wAuth = resolveAuth(data, fail, `${key}.with.${j}`, w.repo, w) ?? auth;
    if (wAuth)
      withRepos.push({
        repo: w.repo,
        branch: w.branch ?? null,
        path: w.path ?? w.repo.split('/')[1] ?? '',
        description: w.description ?? null,
        always: w.always === true,
        auth: wAuth,
      });
  });
  const withKey = `${key}.with`;
  for (const w of withRepos) {
    if (w.repo === r.repo) fail(withKey, `${r.repo} is in its own "with" list.`);
    if (!WithPath.safeParse(w.path).success)
      fail(withKey, `the folder "${w.path}" of ${w.repo} is not correct. Set "path".`);
  }
  const dup = (k: 'repo' | 'path') => withRepos.find((w, i) => withRepos.findIndex((x) => x[k] === w[k]) !== i);
  const dupRepo = dup('repo');
  if (dupRepo) fail(withKey, `${dupRepo.repo} is two times in the "with" list of ${r.repo}.`);
  const dupPath = dup('path');
  if (dupPath) fail(withKey, `two repositories in the "with" list of ${r.repo} use the folder "${dupPath.path}".`);
  return withRepos;
}

function checkPipeline(
  data: FileConfig,
  fail: Fail,
  key: string,
  r: Pick<RepoItem, 'repo' | 'agent' | 'pipeline' | 'pipelineLimits' | 'mcp'>,
): void {
  try {
    const merged = mergePipeline(pipelineLayers(data, r));
    const mcpProblems = mcpStepErrors(merged.steps, r.mcp ?? []);
    if (mcpProblems.length) fail(`${key}.pipeline`, `the pipeline of ${r.repo}: ${mcpProblems.join(' ')}`);
    const over = overLimits(merged, r.pipelineLimits);
    if (over.length) fail(`${key}.pipeline`, `the pipeline of ${r.repo} is above pipelineLimits: ${over.join(', ')}.`);
  } catch (err) {
    if (!(err instanceof PipelineError)) throw err;
    fail(`${key}.pipeline`, `the pipeline of ${r.repo}: ${err.message}`);
  }
}

export function resolveRepositories(data: FileConfig): {
  repositories: { index: number; repo: RepoConfig }[];
  errors: ConfigError[];
} {
  const errors: ConfigError[] = [];
  const fail: Fail = (key, message) => void errors.push({ key, message });
  const repositories: { index: number; repo: RepoConfig }[] = [];
  const jiraPlaces = new Map<string, string>();
  data.repositories.forEach(({ tokenEnv, app, jira, environment, ...r }, index) => {
    const key = `repositories.${index}`;
    const before = errors.length;
    const environmentSettings = resolveEnvironment(data, fail, key, r.repo, environment);
    const auth = resolveAuth(data, fail, key, r.repo, { tokenEnv, app });
    if (!auth && errors.length === before) fail(key, `${r.repo} has no GitHub access. Set "app" or "tokenEnv".`);
    const jiraSettings = jira ? resolveJira(data, fail, key, r.repo, jira, jiraPlaces) : undefined;
    const withRepos = resolveWith(data, fail, key, r, auth);
    checkPipeline(data, fail, key, r);
    if (auth && errors.length === before)
      repositories.push({
        index,
        repo: {
          ...r,
          ...environmentSettings,
          auth,
          with: withRepos,
          ...(jiraSettings ? { jira: jiraSettings } : {}),
        },
      });
  });
  return { repositories, errors };
}
