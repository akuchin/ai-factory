import { parse } from 'yaml';
import { z } from 'zod';
import type { Pipeline, PipelineCheck, PipelineStep, StepRole, TaskState } from '@ai-factory/shared';
import { mergeLayers } from '../merge';
import { errorMessage } from '../util';
import { MergedPipeline, PipelineFile, type PipelineLayer, type PipelineLimits, overLimits } from './schema';

export const PIPELINE_PATH = '.ai-factory/pipeline.yaml';

export class PipelineError extends Error {}

export interface McpServerInfo {
  name: string;
  readOnly?: boolean;
  tools?: string[];
}

export function repoMcpServers(
  catalog: Record<string, { readOnly?: boolean; tools?: string[] }>,
  granted: string[] = [],
): McpServerInfo[] {
  return granted.flatMap((name) => {
    const s = catalog[name];
    return s ? [{ name, readOnly: s.readOnly, tools: s.tools }] : [];
  });
}

const READ_ONLY_ROLES: string[] = ['spec', 'plan', 'triage'];

export function mcpStepErrors(
  steps: Record<string, { mcp?: string[] } | undefined>,
  repoServers: McpServerInfo[],
): string[] {
  return Object.entries(steps).flatMap(([step, s]) =>
    (s?.mcp ?? []).flatMap((name) => {
      const server = repoServers.find((x) => x.name === name);
      if (!server) return [`The step ${step} lists the MCP server "${name}", but the repository does not have it.`];
      if (!READ_ONLY_ROLES.includes(step)) return [];
      return server.readOnly === true
        ? []
        : [`The step ${step} lists the MCP server "${name}", which needs "readOnly: true".`];
    }),
  );
}

function isScriptPath(run: string): boolean {
  return /^\.ai-factory\/[A-Za-z0-9._/-]+$/.test(run) && !run.includes('..');
}

interface LoadOptions {
  layers: PipelineLayer[];
  agents: string[];
  permittedAgents: string[];
  readFile: (path: string) => Promise<string | null>;
  source: string;
  sha?: string;
  grantedSecrets: string[];
  mcpServers?: McpServerInfo[];
  limits: PipelineLimits;
}

export async function tryBuildPipeline(
  text: string | null,
  o: LoadOptions,
): Promise<{ ok: true; pipeline: Pipeline } | { ok: false; error: string }> {
  try {
    return { ok: true, pipeline: await buildPipeline(text, o) };
  } catch (err) {
    if (err instanceof PipelineError) return { ok: false, error: err.message };
    throw err;
  }
}

export function agentLayer(agent: string): PipelineLayer {
  const s = { agent };
  return { steps: { spec: s, code: s, review: s, qa: s, triage: s, plan: s } };
}

function parsePipelineFile(text: string): PipelineLayer {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (err) {
    throw new PipelineError(`${PIPELINE_PATH} is not correct YAML: ${errorMessage(err)}`);
  }
  const parsed = PipelineFile.safeParse(raw);
  if (!parsed.success) throw new PipelineError(`${PIPELINE_PATH} is not correct:\n${z.prettifyError(parsed.error)}`);
  const { version: _, ...layer } = parsed.data;
  return layer;
}

export function mergePipeline(layers: PipelineLayer[]): MergedPipeline {
  const parsed = MergedPipeline.safeParse(mergeLayers(...layers));
  if (!parsed.success) throw new PipelineError(`The pipeline is not correct:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

const STEP_STATE: Record<StepRole, TaskState> = {
  spec: 'spec_running',
  code: 'coding',
  review: 'reviewing',
  qa: 'reviewing',
  triage: 'coding',
  plan: 'spec_running',
};

export function toPipeline(
  m: MergedPipeline,
  source: string,
  scripts: { check: PipelineCheck | null; prepare: PipelineCheck | null },
): Pipeline {
  const step = (role: StepRole): PipelineStep => {
    const s = m.steps[role];
    return {
      name: role,
      role,
      agent: s.agent,
      model: s.model,
      state: STEP_STATE[role],
      maxSeconds: Math.round(s.maxMinutes * 60),
      maxCostUsd: s.maxCostUsd,
      ...(s.instructions ? { instructions: s.instructions } : {}),
      ...(s.extraInstructions ? { extraInstructions: s.extraInstructions } : {}),
      ...(s.secrets?.length ? { secrets: s.secrets } : {}),
      ...(s.mcp ? { mcp: s.mcp } : {}),
    };
  };
  return {
    spec: step('spec'),
    code: step('code'),
    checks: [step('review'), step('qa')],
    triage: step('triage'),
    plan: step('plan'),
    epic: m.epic,
    maxFixRounds: m.maxFixRounds,
    specApproval: m.specApproval,
    questionTimeoutMinutes: m.questionTimeoutMinutes,
    specPath: m.specPath,
    commitSpec: m.commitSpec,
    baselineCheck: m.baselineCheck,
    withSelection: m.withSelection,
    history: m.history,
    maxSpecChanges: m.maxSpecChanges,
    maxPrRounds: m.maxPrRounds,
    prClosedDays: m.prClosedDays,
    maxConflictRounds: m.maxConflictRounds,
    prConflict: m.prConflict,
    prChecks: m.prChecks,
    maxCiRounds: m.maxCiRounds,
    prChecksIgnore: m.prChecksIgnore,
    prChecksTimeoutMinutes: m.prChecksTimeoutMinutes,
    prChecksNoCheckMinutes: m.prChecksNoCheckMinutes,
    ...scripts,
    source,
  };
}

export async function buildPipeline(text: string | null, o: LoadOptions): Promise<Pipeline> {
  const file = text === null ? null : parsePipelineFile(text);
  for (const [name, s] of Object.entries(file?.steps ?? {})) {
    if (s?.agent && !o.permittedAgents.includes(s.agent)) {
      throw new PipelineError(
        `${PIPELINE_PATH}: the step ${name} names the agent "${s.agent}", which factory.yaml does not give to this repository. ` +
          `Use one of: ${o.permittedAgents.join(', ')}.`,
      );
    }
  }
  const m = mergePipeline(file ? [...o.layers, file] : o.layers);
  const over = overLimits(m, o.limits);
  if (over.length) {
    throw new PipelineError(`The pipeline is above the limits of factory.yaml (pipelineLimits): ${over.join(', ')}.`);
  }

  for (const [name, s] of Object.entries(m.steps)) {
    if (!o.agents.includes(s.agent)) {
      throw new PipelineError(
        `${PIPELINE_PATH}: the agent "${s.agent}" of the step ${name} does not exist. ` +
          `Use one of: ${o.agents.join(', ')}.`,
      );
    }
    const secrets = s.secrets ?? [];
    if (secrets.length && (name === 'spec' || name === 'triage' || name === 'plan')) {
      throw new PipelineError(`${PIPELINE_PATH}: the step ${name} gets no secrets. Remove "secrets" from it.`);
    }
    const notGranted = secrets.filter((x) => !o.grantedSecrets.includes(x));
    if (notGranted.length) {
      throw new PipelineError(
        `${PIPELINE_PATH}: the step ${name} needs the secrets ${notGranted.join(', ')}, ` +
          'but the environment of the repository in factory.yaml does not grant them.',
      );
    }
  }

  const mcpProblems = mcpStepErrors(m.steps, o.mcpServers ?? []);
  if (mcpProblems.length) throw new PipelineError(`${PIPELINE_PATH}: ${mcpProblems.join(' ')}`);

  const script = async (kind: 'check' | 'prepare', s: { run?: string; maxMinutes: number }) => {
    if (!s.run) return null;
    const maxSeconds = Math.round(s.maxMinutes * 60);
    if (!isScriptPath(s.run)) return { script: `#!/bin/sh\nset -e\n${s.run}\n`, source: 'command', maxSeconds };
    const text = await o.readFile(s.run);
    if (text === null)
      throw new PipelineError(`${PIPELINE_PATH}: the ${kind} script ${s.run} does not exist on the default branch.`);
    return { script: text, source: s.run, ...(o.sha ? { sha: o.sha } : {}), maxSeconds };
  };
  const scripts = { check: await script('check', m.check), prepare: await script('prepare', m.prepare) };
  return toPipeline(m, text === null ? 'default' : o.source, scripts);
}

export function slugify(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0080-\uffff]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length <= 40) return slug || 'task';
  const cut = slug.slice(0, 41);
  const end = cut.lastIndexOf('-');
  return (end > 0 ? cut.slice(0, end) : slug.slice(0, 40)) || 'task';
}

export function specPathFor(template: string, issueKey: string | number, title: string, prefix = ''): string {
  const slug = prefix ? `${prefix}-${slugify(title)}` : slugify(title);
  return template.replaceAll('{issue}', String(issueKey)).replaceAll('{slug}', slug);
}
