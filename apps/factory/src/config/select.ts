import { authEnvNames } from '../github/auth';
import { agentLayer } from '../pipeline/load';
import type { PipelineLayer } from '../pipeline/schema';
import { AGENT_SECTIONS, type AgentSection, SECTION_TYPES, SIMULATED_AGENT } from './schema';
import type { Config, ConfiguredAgent, EnvironmentEnv, EnvironmentTemplate, RepoConfig } from './types';

export function findRepo<R extends { repo: string }>(config: { repositories: R[] }, repo: string): R | undefined {
  return config.repositories.find((r) => r.repo === repo);
}

export function requireRepo<R extends { repo: string }>(config: { repositories: R[] }, repo: string): R {
  const r = findRepo(config, repo);
  if (!r) throw new Error(`The repository ${repo} is not in factory.yaml.`);
  return r;
}

export function plainEnv(env: EnvironmentEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value]] : [])),
  );
}

export function secretEnv(env: EnvironmentEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) => (typeof value === 'string' ? [] : [[name, value.secret]])),
  );
}

export function repoEnvironment(
  config: Pick<Config, 'environments'>,
  repo: Pick<RepoConfig, 'environment' | 'environmentOverride'>,
): EnvironmentTemplate | undefined {
  const template = repo.environment ? config.environments[repo.environment] : undefined;
  const override = repo.environmentOverride;
  if (!template || !override) return template;
  return {
    ...template,
    tools: { ...template.tools, ...override.tools },
    env: { ...template.env, ...override.env },
  };
}

export function branchLabelPrefix(config: Pick<Config, 'github'>, repo: Pick<RepoConfig, 'github'>): string {
  return repo.github?.branchLabelPrefix ?? config.github.branchLabelPrefix;
}

export function agentsOf(config: Pick<Config, AgentSection>): ConfiguredAgent[] {
  return AGENT_SECTIONS.flatMap((section) =>
    Object.entries(config[section]).map(([name, settings]) => ({ name, type: SECTION_TYPES[section], settings })),
  );
}

export function agentNamesOf(config: Pick<Config, AgentSection>): string[] {
  return [SIMULATED_AGENT, ...agentsOf(config).map((a) => a.name)];
}

export function configuredAgent(config: Pick<Config, AgentSection>, name: string): ConfiguredAgent | undefined {
  return agentsOf(config).find((a) => a.name === name);
}

export function agentFor(config: Pick<Config, 'agent'>, repo: Pick<RepoConfig, 'agent'>): string {
  return repo.agent ?? config.agent;
}

export function repoLanguages(config: Pick<Config, 'translation' | 'repositories'>, repo: string): string[] {
  const own = findRepo(config, repo)?.translation?.languages;
  return own ?? config.translation.languages;
}

export function pipelineLayers(
  config: Pick<Config, 'agent' | 'pipeline'>,
  repo: Pick<RepoConfig, 'agent' | 'pipeline'>,
): PipelineLayer[] {
  return [
    agentLayer(config.agent),
    config.pipeline,
    ...(repo.agent ? [agentLayer(repo.agent)] : []),
    ...(repo.pipeline ? [repo.pipeline] : []),
  ];
}

export function stepAgents(layer: { steps?: Record<string, { agent?: string } | undefined> } | undefined): string[] {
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

export function missingEnvNames(config: Config, env: NodeJS.ProcessEnv): string[] {
  const names = [
    ...config.repositories.flatMap((r) => [r.auth, ...r.with.map((w) => w.auth)]).flatMap((a) => authEnvNames(a)),
    ...Object.values(config.github.apps).flatMap((a) => [a.appIdEnv, a.privateKeyEnv]),
    ...Object.values(config.secrets).flatMap((s) => ('env' in s ? [s.env] : [])),
  ];
  return [...new Set(names)].filter((n) => !env[n]).sort();
}
