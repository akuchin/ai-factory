import { resolve } from 'node:path';
import { AGENT_CREDENTIAL_VARS, pairsOf, permittedAs } from './agent/credentials';
import {
  agentFor,
  agentNamesOf,
  agentsOf,
  AGENT_SECTIONS,
  type AgentSection,
  configuredAgent,
  SECTION_TYPES,
  SIMULATED_AGENT,
  AZURE_ENV,
  type Config,
  type ConfigError,
  type EnvironmentOverride,
  type FileConfig,
  SECRET_REF,
  pipelineLayers,
  plainEnv,
  secretEnv,
  type RepoConfig,
  type WithRepoConfig,
  WithPath,
} from './config';
import { patternGroups } from './domain/commit-message';
import type { GitHubAuth } from './github/auth';
import type { JiraSettings } from './jira/settings';
import { mcpStepErrors, mergePipeline, PipelineError, repoMcpServers } from './pipeline/load';
import { overLimits } from './pipeline/schema';
import { TOOLS_DIR } from './runner/types';

export function agentErrors(config: {
  agent: string;
  repositories: { agent?: string }[];
  runners: { type: string }[];
  claude: Config['claude'];
  copilot: Config['copilot'];
  opencode: Config['opencode'];
}): ConfigError[] {
  if (config.runners.some((r) => r.type === 'docker')) return [];
  const message = (a: string) =>
    `the agent "${a}" needs a runner of the type "docker". Restart the factory to add one.`;
  const needsDocker = (a: string) => configuredAgent(config, a) !== undefined;
  return [
    ...(needsDocker(config.agent) ? [{ key: 'agent', message: message(config.agent) }] : []),
    ...config.repositories.flatMap((r, i) =>
      r.agent && needsDocker(r.agent) ? [{ key: `repositories.${i}.agent`, message: message(r.agent) }] : [],
    ),
  ];
}

function stepAgents(layer: { steps?: Record<string, { agent?: string } | undefined> } | undefined): string[] {
  return Object.values(layer?.steps ?? {}).flatMap((s) => (s?.agent ? [s.agent] : []));
}

export function permittedAgents(
  config: Pick<Config, 'agent' | 'pipeline' | AgentSection>,
  repo: Pick<RepoConfig, 'agent' | 'pipeline'>,
  registered: string[] = [],
): string[] {
  const unconfigured = registered.filter((name) => !agentNamesOf(config).includes(name));
  return [
    ...new Set([agentFor(config, repo), ...stepAgents(config.pipeline), ...stepAgents(repo.pipeline), ...unconfigured]),
  ];
}

export function agentConfigErrors(data: FileConfig): ConfigError[] {
  const errors: ConfigError[] = [];
  const seen = new Map<string, string>();
  for (const section of AGENT_SECTIONS) {
    for (const [name, settings] of Object.entries(data[section])) {
      const key = `${section}.${name}`;
      const other = seen.get(name);
      if (name === SIMULATED_AGENT) errors.push({ key, message: `the name "${SIMULATED_AGENT}" is reserved` });
      else if (other) errors.push({ key, message: `the name "${name}" is also in "${other}": use a name once` });
      seen.set(name, section);
      const type = SECTION_TYPES[section];
      const accepted = permittedAs(type);
      pairsOf(type, settings.credentialEnv).forEach((p, i) => {
        if (accepted && !accepted(p.as)) {
          errors.push({
            key: `${key}.credentialEnv.${i}`,
            message: `"${p.as}" is not accepted for ${type}. ${acceptedText(type)}`,
          });
        }
      });
    }
  }
  const names = agentNamesOf(data);
  const unknown = (key: string, name: string | undefined) =>
    name !== undefined && !names.includes(name)
      ? [{ key, message: `the agent "${name}" is not configured. Use one of: ${names.join(', ')}` }]
      : [];
  const layers = (key: string, layer: Parameters<typeof stepAgents>[0]) =>
    Object.entries(layer?.steps ?? {}).flatMap(([step, s]) => unknown(`${key}.steps.${step}.agent`, s?.agent));
  return [
    ...errors,
    ...unknown('agent', data.agent),
    ...layers('pipeline', data.pipeline),
    ...data.repositories.flatMap((r, i) => [
      ...unknown(`repositories.${i}.agent`, r.agent),
      ...layers(`repositories.${i}.pipeline`, r.pipeline),
    ]),
  ];
}

function acceptedText(type: string): string {
  if (type === 'claude-code') return 'Use CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY.';
  if (type === 'copilot-cli') return 'Use COPILOT_GITHUB_TOKEN.';
  return 'Use a name that ends with _API_KEY.';
}

function agentCredentialNames(data: Pick<Config, 'claude' | 'copilot' | 'opencode'>): string[] {
  return agentsOf(data).flatMap((a) => pairsOf(a.type, a.settings.credentialEnv).flatMap((p) => [p.env, p.as]));
}

const RUNNER_VARS = new Set(['DOCKER_HOST', 'TESTCONTAINERS_HOST_OVERRIDE']);

function reservedEnvNames(data: FileConfig): Set<string> {
  return new Set(['HOME', 'PATH', 'USER', ...AGENT_CREDENTIAL_VARS, ...agentCredentialNames(data)]);
}

const forbiddenVar = (reserved: Set<string>, v: string) =>
  reserved.has(v) || v.startsWith('FACTORY_') || v.startsWith('MISE_') || RUNNER_VARS.has(v);

function overrideErrors(data: FileConfig, repo: string, name: string, override: EnvironmentOverride): string[] {
  const template = data.environments[name];
  if (!template) return [];
  const reserved = reservedEnvNames(data);
  const secretVars = secretEnv(template.env);
  const errors: string[] = [];
  for (const v of Object.keys(override.env)) {
    if (forbiddenVar(reserved, v)) errors.push(`${repo} must not set the variable ${v}.`);
    else if (secretVars[v])
      errors.push(`${repo} must not change the variable ${v}: it is a secret of the environment "${name}".`);
  }
  const clash = template.volumes.find((v) => v.path === TOOLS_DIR || v.path.startsWith(`${TOOLS_DIR}/`));
  if (Object.keys(override.tools).length > 0 && clash)
    errors.push(`${repo} adds "tools", but the environment "${name}" has a volume on ${clash.path}.`);
  return errors;
}

export function environmentErrors(data: FileConfig): ConfigError[] {
  const errors: ConfigError[] = [];
  const fail = (key: string, message: string) => void errors.push({ key, message });
  const reserved = reservedEnvNames(data);
  for (const [name, e] of Object.entries(data.environments)) {
    const key = `environments.${name}`;
    for (const secret of [...e.files.map((f) => f.secret), ...Object.values(secretEnv(e.env))]) {
      if (!data.secrets[secret])
        fail(key, `the environment "${name}" uses the secret "${secret}", but "secrets" has no such secret.`);
    }
    const paths = e.files.map((f) => f.path);
    const dupPath = paths.find((p, i) => paths.indexOf(p) !== i);
    if (dupPath) fail(key, `the environment "${name}" has two secret files with the path ${dupPath}.`);
    for (const v of Object.keys(e.env)) {
      if (forbiddenVar(reserved, v)) fail(key, `the environment "${name}" must not set the variable ${v}.`);
    }
    for (const [v, value] of Object.entries(plainEnv(e.env))) {
      if (data.secrets[value])
        fail(
          key,
          `the variable ${v} of the environment "${name}" is "${value}", the name of a secret. ` +
            `For the secret, write ${v}: { secret: ${value} }.`,
        );
    }
    if (e.volumes.some((v) => v.name === data.toolcache.volume))
      fail(key, `the environment "${name}" must not mount the tool cache volume ${data.toolcache.volume}.`);
    const clash = e.volumes.find((v) => v.path === TOOLS_DIR || v.path.startsWith(`${TOOLS_DIR}/`));
    if (Object.keys(e.tools).length > 0 && clash)
      fail(key, `the environment "${name}" has "tools", so its volume must not use the path ${clash.path}.`);
  }
  return errors;
}

export function mcpErrors(data: FileConfig): ConfigError[] {
  const errors: ConfigError[] = [];
  const fail = (key: string, message: string) => void errors.push({ key, message });
  const reserved = reservedEnvNames(data);
  for (const [name, server] of Object.entries(data.mcpServers)) {
    const key = `mcpServers.${name}`;
    const values = 'command' in server ? server.env : server.headers;
    const field = 'command' in server ? 'env' : 'headers';
    for (const [k, v] of Object.entries(values ?? {})) {
      if (v.replace(SECRET_REF, '').includes('${secret:')) {
        fail(key, `the MCP server "${name}" has ${field} ${k} with a "\${secret:" that is not a correct reference.`);
      }
      for (const m of v.matchAll(SECRET_REF)) {
        const secret = m[1] ?? '';
        if (!data.secrets[secret])
          fail(
            key,
            `the MCP server "${name}" uses the secret "${secret}" in ${field} ${k}, but "secrets" has no such secret.`,
          );
      }
    }
    if ('command' in server) {
      for (const v of Object.keys(server.env ?? {})) {
        if (reserved.has(v) || v.startsWith('FACTORY_'))
          fail(key, `the MCP server "${name}" must not set the variable ${v}.`);
      }
    }
  }
  data.repositories.forEach((r, i) => {
    for (const m of r.mcp ?? []) {
      if (!data.mcpServers[m])
        fail(`repositories.${i}.mcp`, `${r.repo} grants the MCP server "${m}", but mcpServers has no such server.`);
    }
  });
  for (const [step, s] of Object.entries(data.pipeline.steps ?? {})) {
    if (s?.mcp !== undefined)
      fail(
        'pipeline',
        `steps.${step}.mcp is permitted only in repositories[].pipeline and in .ai-factory/pipeline.yaml.`,
      );
  }
  return errors;
}

export function authErrors(
  data: FileConfig,
  env: NodeJS.ProcessEnv,
): { errors: ConfigError[]; sessionKey: string | null } {
  const errors: ConfigError[] = [];
  const fail = (key: string, message: string) => void errors.push({ key, message });
  const providerIds = data.authProviders.map((p) => p.id);
  const dupProvider = providerIds.find((id, i) => providerIds.indexOf(id) !== i);
  if (dupProvider) fail('authProviders', `two authProviders have the id "${dupProvider}".`);
  data.authProviders.forEach((p, i) => {
    if (p.flow === 'code' && !env[p.clientSecretEnv])
      fail(
        `authProviders.${i}.clientSecretEnv`,
        `the provider "${p.id}" needs the environment variable ${p.clientSecretEnv}, but it is not set.`,
      );
  });
  const sessionKey = data.authProviders.length > 0 ? (env.FACTORY_SESSION_KEY ?? '') : null;
  if (sessionKey !== null && !/^[0-9a-fA-F]{64}$/.test(sessionKey)) {
    fail(
      'authProviders',
      'authProviders needs the environment variable FACTORY_SESSION_KEY: 64 hexadecimal characters (32 bytes). ' +
        'Make a key with: openssl rand -hex 32',
    );
  }
  return { errors, sessionKey };
}

const LOOPBACK_HOSTS = new Set(['localhost', '[::1]']);

export function isLoopbackUrl(url: string): boolean {
  const host = new URL(url).hostname;
  return LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(host);
}

export function openAccessErrors(data: FileConfig): ConfigError[] {
  if (data.authProviders.length > 0 || isLoopbackUrl(data.publicUrl)) return [];
  return [
    {
      key: 'authProviders',
      message:
        `publicUrl ${data.publicUrl} is not a loopback address, so the factory needs a login. ` +
        'Add authProviders, or set publicUrl to http://localhost:<port> and open the dashboard through an SSH tunnel.',
    },
  ];
}

export function resolveRepositories(data: FileConfig): {
  repositories: { index: number; repo: RepoConfig }[];
  errors: ConfigError[];
} {
  const errors: ConfigError[] = [];
  const fail = (key: string, message: string) => void errors.push({ key, message });
  const resolveAuth = (key: string, repo: string, a: { tokenEnv?: string; app?: string }): GitHubAuth | null => {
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
  };
  const resolveJira = (
    key: string,
    r: { repo: string; authors: string },
    jira: NonNullable<FileConfig['repositories'][number]['jira']>,
  ): JiraSettings | undefined => {
    const site = data.jira.sites[jira.site];
    if (!site) {
      fail(`${key}.jira.site`, `${r.repo} uses the Jira site "${jira.site}", but jira.sites has no such site.`);
      return undefined;
    }
    const filter = (jira.filter ?? '').trim();
    const place = `${jira.site}\n${jira.project.toLowerCase()}\n${filter}`;
    const first = jiraPlaces.get(place);
    if (first) {
      fail(key, `${r.repo} and ${first} use the same Jira site, project, and filter. Set a different filter.`);
    }
    jiraPlaces.set(place, r.repo);
    if (jira.statuses.trigger.toLowerCase() === jira.statuses.review.toLowerCase()) {
      fail(`${key}.jira.statuses`, `${r.repo} has the same status "${jira.statuses.trigger}" for trigger and review.`);
    }
    return {
      ...site,
      project: jira.project,
      ...(filter ? { filter } : {}),
      statuses: jira.statuses,
    };
  };
  const repositories: { index: number; repo: RepoConfig }[] = [];
  const jiraPlaces = new Map<string, string>();
  data.repositories.forEach(({ tokenEnv, app, jira, environment: envSetting, ...r }, index) => {
    const key = `repositories.${index}`;
    const before = errors.length;
    const {
      name: environment,
      tools,
      env,
    } = typeof envSetting === 'string' ? { name: envSetting } : (envSetting ?? {});
    const environmentOverride: EnvironmentOverride | undefined =
      tools || env ? { tools: tools ?? {}, env: env ?? {} } : undefined;
    if (environment && !data.environments[environment]) {
      fail(`${key}.environment`, `the environment "${environment}" of ${r.repo} does not exist.`);
    }
    if (environment && environmentOverride) {
      for (const m of overrideErrors(data, r.repo, environment, environmentOverride)) fail(`${key}.environment`, m);
    }
    const auth = resolveAuth(key, r.repo, { tokenEnv, app });
    if (!auth && errors.length === before) fail(key, `${r.repo} has no GitHub access. Set "app" or "tokenEnv".`);
    const jiraSettings = jira ? resolveJira(key, r, jira) : undefined;
    const withRepos: WithRepoConfig[] = [];
    r.with.forEach((w, j) => {
      const wAuth = resolveAuth(`${key}.with.${j}`, w.repo, w) ?? auth;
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
    try {
      const merged = mergePipeline(pipelineLayers(data, r));
      const mcpProblems = mcpStepErrors(merged.steps, repoMcpServers(data.mcpServers, r.mcp));
      if (mcpProblems.length) fail(`${key}.pipeline`, `the pipeline of ${r.repo}: ${mcpProblems.join(' ')}`);
      const over = overLimits(merged, r.pipelineLimits);
      if (over.length)
        fail(`${key}.pipeline`, `the pipeline of ${r.repo} is above pipelineLimits: ${over.join(', ')}.`);
    } catch (err) {
      if (!(err instanceof PipelineError)) throw err;
      fail(`${key}.pipeline`, `the pipeline of ${r.repo}: ${err.message}`);
    }
    if (auth && errors.length === before)
      repositories.push({
        index,
        repo: {
          ...r,
          ...(environment ? { environment } : {}),
          ...(environmentOverride ? { environmentOverride } : {}),
          auth,
          with: withRepos,
          ...(jiraSettings ? { jira: jiraSettings } : {}),
        },
      });
  });
  return { repositories, errors };
}

export function commitMessageErrors(data: FileConfig): ConfigError[] {
  return data.repositories.flatMap((r, i): ConfigError[] => {
    const { pattern } = r.commitMessage;
    if (pattern === undefined) return [];
    const key = `repositories[${i}].commitMessage.pattern`;
    try {
      return patternGroups(pattern) < 1
        ? [{ key, message: `${r.repo} has a pattern with no capture group. Group 1 is the task prefix.` }]
        : [];
    } catch (err) {
      return [{ key, message: `${r.repo} has a pattern that does not compile: ${(err as Error).message}` }];
    }
  });
}

export function placeErrors(repositories: { index: number; repo: RepoConfig }[]): ConfigError[] {
  const errors: ConfigError[] = [];
  const places = new Map<string, string>();
  for (const { index, repo: r } of repositories) {
    const prefix = r.branchPrefix;
    for (const [name, where] of [
      [r.repo, 'a repository'],
      ...r.with.map((w) => [w.repo, `in "with" of ${r.repo}`]),
    ] as [string, string][]) {
      const place = `${name.toLowerCase()} ${prefix}`;
      const first = places.get(place);
      if (first)
        errors.push({
          key: `repositories.${index}`,
          message: `${name} is ${first} and also ${where}. Both give the branches ${prefix}/<issue>. Set a different "branchPrefix" on one of them, or use the repository in one place only.`,
        });
      places.set(place, where);
    }
  }
  return errors;
}

export function runnerErrors(data: FileConfig): ConfigError[] {
  const errors: ConfigError[] = [];
  data.runners.forEach((r, i) => {
    if (r.power && r.type !== 'docker')
      errors.push({
        key: `runners.${i}.power`,
        message: `the runner "${r.name}" has "power", but only a runner of the type "docker" can have it.`,
      });
  });
  return errors;
}

export function databaseUrlErrors(env: NodeJS.ProcessEnv): ConfigError[] {
  return env.FACTORY_DATABASE_URL ? [] : [{ key: '', message: 'Set the environment variable FACTORY_DATABASE_URL.' }];
}

export function processSettings(
  env: NodeJS.ProcessEnv,
): Pick<Config, 'databaseUrl' | 'temporalAddress' | 'listenHost' | 'listenPort' | 'dataDir' | 'dashboardDir'> {
  return {
    databaseUrl: env.FACTORY_DATABASE_URL ?? '',
    temporalAddress: env.TEMPORAL_ADDRESS ?? 'localhost:7233',
    listenHost: env.FACTORY_LISTEN_HOST ?? '127.0.0.1',
    listenPort: Number(env.FACTORY_PORT ?? 8080),
    dataDir: resolve(env.FACTORY_DATA_DIR ?? 'data'),
    dashboardDir: resolve(env.FACTORY_DASHBOARD_DIR ?? '../dashboard/dist'),
  };
}

function smtpEnvNames(data: FileConfig): string[] {
  const smtp = data.notifications?.email?.smtp;
  return smtp?.userEnv && smtp.passwordEnv ? [smtp.userEnv, smtp.passwordEnv] : [];
}

export function secretEnvNames(data: FileConfig, repositories: RepoConfig[], sessionKey: string | null): string[] {
  return [
    ...new Set([
      ...repositories
        .flatMap((r) => [r.auth, ...r.with.map((w) => w.auth)])
        .map((a) => (a.kind === 'token' ? a.tokenEnv : a.privateKeyEnv)),
      ...AGENT_CREDENTIAL_VARS,
      ...agentCredentialNames(data),
      ...data.authProviders.flatMap((p) => (p.flow === 'code' ? [p.clientSecretEnv] : [])),
      ...smtpEnvNames(data),
      ...(sessionKey === null ? [] : ['FACTORY_SESSION_KEY']),
      ...Object.values(data.secrets).flatMap((s) => ('env' in s ? [s.env] : [])),
      ...(data.runners.some((r) => r.power?.provider === 'azure-vm') ? AZURE_ENV : []),
    ]),
  ];
}
