import type { CiLimits } from '../../src/domain/ci-failures';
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
  tools: Record<string, string>;
}

const RAW = parse(readFileSync(DEFAULTS_PATH, 'utf8')) as {
  claude: { 'claude-code': AgentDefaults };
  copilot: { 'copilot-cli': AgentDefaults };
  opencode: { opencode: AgentDefaults };
  pipeline: PipelineLayer;
  pipelineLimits: PipelineLimits;
  ciFailureContext: CiLimits;
};

export const DEFAULTS = {
  ...RAW,
  claude: RAW.claude['claude-code'],
  copilot: RAW.copilot['copilot-cli'],
  opencode: RAW.opencode.opencode,
};

export const AGENT_BASE_IMAGE = DEFAULTS.claude.image;

export function defaultPipeline(agent: string): ResolvedPipeline {
  return resolvePipeline(
    toPipeline(mergePipeline([agentLayer(agent), DEFAULTS.pipeline]), 'default', { check: null, prepare: null }),
  );
}

export const DEFAULT_EPIC: EpicSettings = mergePipeline([agentLayer('simulated'), DEFAULTS.pipeline]).epic;
