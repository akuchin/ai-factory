import type { Agent } from '../agent/types';
import { type Config, plainEnv, type RepoConfig, repoEnvironment } from '../config';
import type { WorkspaceSpec } from '../runner/types';

export function workspaceSpec(
  config: Pick<Config, 'environments' | 'toolcache'>,
  repo: Pick<RepoConfig, 'environment' | 'environmentOverride'>,
  agent: Pick<Agent, 'defaultImage' | 'tools'>,
  taskId: number,
  runId: string,
): WorkspaceSpec {
  const environment = repoEnvironment(config, repo);
  const environmentTools = environment?.tools ?? {};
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
  if (Object.keys(environmentTools).length === 0) return spec;
  return {
    ...spec,
    tools: { ...config.toolcache, tools: { ...agent.tools, ...environmentTools }, lock: '', lockPage: '' },
  };
}
