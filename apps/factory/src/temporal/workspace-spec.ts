import type { Agent } from '../agent/types';
import { type Config, plainEnv, type RepoConfig, repoEnvironment } from '../config';
import { lockedToolsSpec } from '../runner/locked-tools';
import type { Runner, WorkspaceSpec } from '../runner/types';
import type { RunContext } from './agent-input';
import type { Deps } from './deps';

export function workspaceSpec(
  config: Pick<Config, 'environments' | 'toolcache'>,
  repo: Pick<RepoConfig, 'environment' | 'environmentOverride'>,
  agent: Pick<Agent, 'defaultImage' | 'tools'>,
  taskId: number,
  runId: string,
): WorkspaceSpec {
  const environment = repoEnvironment(config, repo);
  const tools = { ...agent.tools, ...environment?.tools };
  const spec: WorkspaceSpec = {
    taskId,
    runId,
    image: environment?.image ?? agent.defaultImage,
    env: {},
    volumes: environment?.volumes ?? [],
    docker: environment?.docker ?? false,
  };
  const vars = environment ? plainEnv(environment.env) : {};
  if (Object.keys(vars).length > 0) spec.vars = vars;
  if (Object.keys(tools).length === 0) return spec;
  return { ...spec, tools: { ...config.toolcache, tools, lock: '', lockPage: '' } };
}

export function lockedWorkspaceSpec(
  { store, config }: Pick<Deps, 'store' | 'config'>,
  runner: Runner,
  { repo, agent, base }: Pick<RunContext, 'repo' | 'agent' | 'base'>,
  signal: AbortSignal,
): Promise<WorkspaceSpec> {
  return lockedToolsSpec(
    store,
    runner,
    workspaceSpec(config, repo, agent, base.taskId, base.runId),
    `factory (task ${base.taskId})`,
    `${config.publicUrl}/settings/tools`,
    signal,
  );
}
