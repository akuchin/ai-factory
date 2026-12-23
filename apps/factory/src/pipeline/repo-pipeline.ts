import { shortSha } from '@ai-factory/shared';
import { type Config, permittedAgents, pipelineLayers, type RepoConfig } from '../config';
import { grantedSecrets } from '../secrets';
import { PIPELINE_PATH, tryBuildPipeline } from './load';

interface PipelineFileSource {
  text: string | null;
  read: (path: string) => Promise<string | null>;
  sha?: string;
}

export function buildRepoPipeline(config: Config, repo: RepoConfig, agentNames: string[], file: PipelineFileSource) {
  const sha = file.sha === undefined ? undefined : shortSha(file.sha);
  return tryBuildPipeline(file.text, {
    layers: pipelineLayers(config, repo),
    limits: repo.pipelineLimits,
    agents: agentNames,
    permittedAgents: permittedAgents(config, repo, agentNames),
    readFile: file.read,
    ...(sha ? { sha } : {}),
    source: sha ? `${PIPELINE_PATH}@${sha}` : PIPELINE_PATH,
    grantedSecrets: grantedSecrets(config, repo),
    mcpServers: repo.mcp ?? [],
  });
}
