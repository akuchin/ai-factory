import { parse } from 'yaml';
import { z } from 'zod';
import { PROTECTED_TOP_DIRS, SecretName } from '../config';
import {
  DEFAULT_EPIC_SETTINGS,
  defaultPipeline,
  defaultPlanStep,
  defaultTriageStep,
  MODEL_TIERS,
  type Pipeline,
  type PipelineStep,
  SPEC_APPROVAL_MODES,
  STORY_PR_MODES,
} from '@ai-factory/shared';
import { errorMessage } from '../util';

export const PIPELINE_PATH = '.ai-factory/pipeline.yaml';

// docs/PIPELINE.md documents this schema and defaultPipeline(). Update it when you change them.
const Step = z
  .object({
    agent: z.string().min(1).optional(),
    /** factory.yaml gives the model of the level for the agent. */
    model: z.enum(MODEL_TIERS).optional(),
    maxMinutes: z
      .number()
      .positive()
      .max(24 * 60)
      .optional(),
    maxCostUsd: z.number().positive().max(1000).optional(),
    instructions: z.string().min(1).optional(),
    extraInstructions: z.string().min(1).optional(),
    secrets: z
      .array(SecretName)
      .refine((s) => new Set(s).size === s.length, 'a secret is two times in the list')
      .optional(),
  })
  .strict();

const FileSchema = z
  .object({
    version: z.literal(1),
    specApproval: z.enum(SPEC_APPROVAL_MODES).optional(),
    questionTimeoutMinutes: z
      .number()
      .int()
      .min(0)
      .max(7 * 24 * 60)
      .optional(),
    specPath: z
      .string()
      .min(1)
      .refine((p) => !p.startsWith('/') && !p.split('/').includes('..'), 'use a relative path in the repository')
      // Stricter than PROTECTED_DIRS: all of .github/ is refused, not only .github/workflows/.
      .refine((p) => !PROTECTED_TOP_DIRS.some((d) => p.startsWith(`${d}/`)), 'the agents must not change this folder')
      .optional(),
    maxFixRounds: z.number().int().min(0).max(10).optional(),
    maxSpecChanges: z.number().int().min(0).max(10).optional(),
    maxPrRounds: z.number().int().min(0).max(10).optional(),
    prClosedDays: z.number().int().min(1).max(90).optional(),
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
      .object({
        spec: Step.optional(),
        code: Step.optional(),
        review: Step.optional(),
        qa: Step.optional(),
        triage: Step.optional(),
        plan: Step.optional(),
      })
      .strict()
      .optional(),
    epic: z
      .object({
        maxParallelStories: z.number().int().min(1).max(10).optional(),
        storySpecApproval: z.enum(SPEC_APPROVAL_MODES).optional(),
        maxConflictRounds: z.number().int().min(0).max(5).optional(),
        storyPr: z.enum(STORY_PR_MODES).optional(),
        autoSplit: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export class PipelineError extends Error {}

export function isScriptPath(run: string): boolean {
  return /^\.ai-factory\/[A-Za-z0-9._/-]+$/.test(run) && !run.includes('..');
}

export interface LoadOptions {
  /** Steps with no agent use it. */
  defaultAgent: string;
  agents: string[];
  /** A file of the default branch at the same commit. null: the file does not exist. */
  readFile: (path: string) => Promise<string | null>;
  /** "default" or ".ai-factory/pipeline.yaml@<commit>". */
  source: string;
  /** A step cannot ask for other secrets. */
  grantedSecrets: string[];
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

export async function buildPipeline(text: string | null, o: LoadOptions): Promise<Pipeline> {
  const base = defaultPipeline(o.defaultAgent);
  if (text === null) return base;

  let raw: unknown;
  try {
    raw = parse(text);
  } catch (err) {
    throw new PipelineError(`${PIPELINE_PATH} is not correct YAML: ${errorMessage(err)}`);
  }
  const parsed = FileSchema.safeParse(raw);
  if (!parsed.success) throw new PipelineError(`${PIPELINE_PATH} is not correct:\n${z.prettifyError(parsed.error)}`);
  const f = parsed.data;

  const step = (s: PipelineStep): PipelineStep => {
    const over = f.steps?.[s.role];
    if (!over) return s;
    const agent = over.agent ?? s.agent;
    if (!o.agents.includes(agent)) {
      throw new PipelineError(
        `${PIPELINE_PATH}: the agent "${agent}" of the step ${s.name} does not exist. ` +
          `Use one of: ${o.agents.join(', ')}.`,
      );
    }
    const secrets = over.secrets ?? [];
    if (secrets.length && (s.role === 'spec' || s.role === 'triage' || s.role === 'plan')) {
      throw new PipelineError(`${PIPELINE_PATH}: the step ${s.name} gets no secrets. Remove "secrets" from it.`);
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
    triage: step(base.triage ?? defaultTriageStep(o.defaultAgent)),
    plan: step(base.plan ?? defaultPlanStep(o.defaultAgent)),
    epic: { ...DEFAULT_EPIC_SETTINGS, ...f.epic },
    maxFixRounds: f.maxFixRounds ?? base.maxFixRounds,
    specApproval: f.specApproval ?? base.specApproval,
    questionTimeoutMinutes: f.questionTimeoutMinutes ?? base.questionTimeoutMinutes,
    specPath: f.specPath ?? base.specPath,
    maxSpecChanges: f.maxSpecChanges ?? base.maxSpecChanges,
    maxPrRounds: f.maxPrRounds ?? base.maxPrRounds,
    prClosedDays: f.prClosedDays ?? base.prClosedDays,
    check,
    prepare,
    source: o.source,
  };
}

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

/** A story has the issue of its epic, so its slug keeps two stories apart. An epic plan gets the prefix "epic". */
export function specPathFor(template: string, issueNumber: number, title: string, prefix = ''): string {
  const slug = prefix ? `${prefix}-${slugify(title)}` : slugify(title);
  return template.replaceAll('{issue}', String(issueNumber)).replaceAll('{slug}', slug);
}
