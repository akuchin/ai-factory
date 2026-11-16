import { parse } from 'yaml';
import { z } from 'zod';
import { defaultPipeline, MODEL_TIERS, type Pipeline, type PipelineStep, type StepRole } from '@ai-factory/shared';

export const PIPELINE_PATH = '.ai-factory/pipeline.yaml';

// docs/PIPELINE.md documents this schema and defaultPipeline(). Update it when you change them.
const Step = z
  .object({
    agent: z.string().min(1).optional(),
    /** The model level. factory.yaml gives the model of the level for the agent. */
    model: z.enum(MODEL_TIERS).optional(),
    maxMinutes: z
      .number()
      .positive()
      .max(24 * 60)
      .optional(),
    maxCostUsd: z.number().positive().max(1000).optional(),
    instructions: z.string().min(1).optional(),
    extraInstructions: z.string().min(1).optional(),
    /** The names of the project secrets from factory.yaml. */
    secrets: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use the name of a secret in factory.yaml'))
      .refine((s) => new Set(s).size === s.length, 'a secret is two times in the list')
      .optional(),
  })
  .strict();

const FileSchema = z
  .object({
    version: z.literal(1),
    specApproval: z.enum(['manual', 'auto']).optional(),
    specPath: z
      .string()
      .min(1)
      .refine((p) => !p.startsWith('/') && !p.split('/').includes('..'), 'use a relative path in the repository')
      .refine(
        (p) => !p.startsWith('.ai-factory/') && !p.startsWith('.github/'),
        'the agents must not change this folder',
      )
      .optional(),
    maxFixRounds: z.number().int().min(0).max(10).optional(),
    maxSpecChanges: z.number().int().min(0).max(10).optional(),
    check: z
      .object({
        /** A script in .ai-factory/ or one shell command. */
        run: z.string().min(1),
        maxSeconds: z
          .number()
          .int()
          .positive()
          .max(4 * 3600)
          .default(900),
      })
      .strict()
      .optional(),
    prepare: z
      .object({
        /** A script in .ai-factory/ or one shell command. */
        run: z.string().min(1),
        maxSeconds: z.number().int().positive().max(3600).default(600),
      })
      .strict()
      .optional(),
    steps: z
      .object({ spec: Step.optional(), code: Step.optional(), review: Step.optional(), qa: Step.optional() })
      .strict()
      .optional(),
  })
  .strict();

export class PipelineError extends Error {}

/** True if check.run or prepare.run names a script file, not a shell command. */
export function isScriptPath(run: string): boolean {
  return /^\.ai-factory\/[A-Za-z0-9._/-]+$/.test(run) && !run.includes('..');
}

export interface LoadOptions {
  /** The agent from factory.yaml. Steps with no agent use it. */
  defaultAgent: string;
  /** The IDs of the agents that the factory has. */
  agents: string[];
  /** Reads a file of the default branch at the same commit. Returns null if the file does not exist. */
  readFile: (path: string) => Promise<string | null>;
  /** "default" or ".ai-factory/pipeline.yaml@<commit>". */
  source: string;
  /** The secrets that the environment of the repository grants. A step cannot ask for other secrets. */
  grantedSecrets: string[];
}

/**
 * Builds the pipeline of a task from the text of pipeline.yaml. null text gives the default pipeline.
 * It throws a PipelineError with a clear message if the file is not correct.
 */
export async function buildPipeline(text: string | null, o: LoadOptions): Promise<Pipeline> {
  const base = defaultPipeline(o.defaultAgent);
  if (text === null) return base;

  let raw: unknown;
  try {
    raw = parse(text);
  } catch (err) {
    throw new PipelineError(`${PIPELINE_PATH} is not correct YAML: ${(err as Error).message}`);
  }
  const parsed = FileSchema.safeParse(raw);
  if (!parsed.success) throw new PipelineError(`${PIPELINE_PATH} is not correct:\n${z.prettifyError(parsed.error)}`);
  const f = parsed.data;

  const step = (s: PipelineStep): PipelineStep => {
    const over = f.steps?.[s.role as StepRole];
    if (!over) return s;
    const agent = over.agent ?? s.agent;
    if (!o.agents.includes(agent)) {
      throw new PipelineError(
        `${PIPELINE_PATH}: the agent "${agent}" of the step ${s.name} does not exist. ` +
          `Use one of: ${o.agents.join(', ')}.`,
      );
    }
    const secrets = over.secrets ?? [];
    if (secrets.length && s.role === 'spec') {
      throw new PipelineError(`${PIPELINE_PATH}: the step spec gets no secrets. Remove "secrets" from it.`);
    }
    const notGranted = secrets.filter((x) => !o.grantedSecrets.includes(x));
    if (notGranted.length) {
      throw new PipelineError(
        `${PIPELINE_PATH}: the step ${s.name} needs the secrets ${notGranted.join(', ')}, ` +
          'but the environment of the repository in factory.yaml does not grant them.',
      );
    }
    return {
      ...s,
      agent,
      model: over.model ?? s.model,
      maxSeconds: over.maxMinutes ? Math.round(over.maxMinutes * 60) : s.maxSeconds,
      maxCostUsd: over.maxCostUsd ?? s.maxCostUsd,
      ...(over.instructions ? { instructions: over.instructions } : {}),
      ...(over.extraInstructions ? { extraInstructions: over.extraInstructions } : {}),
      ...(secrets.length ? { secrets } : {}),
    };
  };

  // The factory keeps the text of the script from the default branch. A change in the task branch has no effect.
  const script = async (kind: 'check' | 'prepare', s: { run: string; maxSeconds: number } | undefined) => {
    if (!s) return null;
    if (!isScriptPath(s.run))
      return { script: `#!/bin/sh\nset -e\n${s.run}\n`, source: 'command', maxSeconds: s.maxSeconds };
    const text = await o.readFile(s.run);
    if (text === null)
      throw new PipelineError(`${PIPELINE_PATH}: the ${kind} script ${s.run} does not exist on the default branch.`);
    return { script: text, source: s.run, maxSeconds: s.maxSeconds };
  };
  const check = await script('check', f.check);
  const prepare = await script('prepare', f.prepare);

  return {
    spec: step(base.spec),
    code: step(base.code),
    checks: base.checks.map(step),
    maxFixRounds: f.maxFixRounds ?? base.maxFixRounds,
    specApproval: f.specApproval ?? base.specApproval,
    specPath: f.specPath ?? base.specPath,
    maxSpecChanges: f.maxSpecChanges ?? base.maxSpecChanges,
    check,
    prepare,
    source: o.source,
  };
}

/** The issue title in lowercase ASCII with dashes, 40 characters or less. */
export function slugify(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0080-\uffff]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length <= 40) return slug || 'task';
  // Cut at the last full word.
  const cut = slug.slice(0, 41);
  const end = cut.lastIndexOf('-');
  return (end > 0 ? cut.slice(0, end) : slug.slice(0, 40)) || 'task';
}

export function specPathFor(template: string, issueNumber: number, title: string): string {
  return template.replaceAll('{issue}', String(issueNumber)).replaceAll('{slug}', slugify(title));
}
