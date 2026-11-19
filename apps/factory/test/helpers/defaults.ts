import { readFileSync } from 'node:fs';
import { type EpicSettings, type ModelTier, type ResolvedPipeline, resolvePipeline } from '@ai-factory/shared';
import { parse } from 'yaml';
import { DEFAULTS_PATH } from '../../src/config';
import { agentLayer, mergePipeline, toPipeline } from '../../src/pipeline/load';
import type { PipelineLayer, PipelineLimits } from '../../src/pipeline/schema';

interface AgentDefaults {
  models: Record<ModelTier, string>;
  credentialEnv: string[];
  image: string;
}

export const DEFAULTS = parse(readFileSync(DEFAULTS_PATH, 'utf8')) as {
  claude: AgentDefaults;
  copilot: AgentDefaults;
  pipeline: PipelineLayer;
  pipelineLimits: PipelineLimits;
};

export const AGENT_BASE_IMAGE = DEFAULTS.claude.image;

/** The pipeline of a repository with no pipeline.yaml and no pipeline in factory.yaml. */
export function defaultPipeline(agent: string): ResolvedPipeline {
  return resolvePipeline(
    toPipeline(mergePipeline([agentLayer(agent), DEFAULTS.pipeline]), 'default', { check: null, prepare: null }),
  );
}

export const DEFAULT_EPIC: EpicSettings = mergePipeline([agentLayer('simulated'), DEFAULTS.pipeline]).epic;
