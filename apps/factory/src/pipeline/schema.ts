import { MODEL_TIERS, PR_CONFLICT_MODES, SPEC_APPROVAL_MODES, STORY_PR_MODES } from '@ai-factory/shared';
import { z } from 'zod';
import { PROTECTED_TOP_DIRS, SecretName } from '../names';

// docs/PIPELINE.md documents these keys. apps/factory/factory.defaults.yaml gives their default values.
// A layer (factory.yaml, a repository in factory.yaml, .ai-factory/pipeline.yaml) can leave out each key.
// The merge of all layers must have each key that is not optional below.

const Step = z
  .object({
    agent: z.string().min(1),
    /** factory.yaml gives the model of the level for the agent. */
    model: z.enum(MODEL_TIERS),
    maxMinutes: z
      .number()
      .positive()
      .max(24 * 60),
    maxCostUsd: z.number().positive().max(1000),
    instructions: z.string().min(1).optional(),
    extraInstructions: z.string().min(1).optional(),
    secrets: z
      .array(SecretName)
      .refine((s) => new Set(s).size === s.length, 'a secret is two times in the list')
      .optional(),
  })
  .strict();

/** No "run": no script. A layer can give maxMinutes for the "run" of a later layer. */
const script = (maxMinutes: number) =>
  z
    .object({
      /** A script in .ai-factory/ or one shell command. */
      run: z.string().min(1).optional(),
      maxMinutes: z.number().positive().max(maxMinutes),
    })
    .strict();
const Check = script(4 * 60);
const Prepare = script(60);

/**
 * The script of .ai-factory/pipeline.yaml: "run" is necessary. "maxSeconds" is the old name of the time limit.
 * The repositories change their files later than the factory, so the old name stays valid.
 */
const fileScript = (s: typeof Check) =>
  s
    .partial()
    .required({ run: true })
    .extend({ maxSeconds: z.number().int().positive().optional() })
    .strict()
    .refine((c) => c.maxSeconds === undefined || c.maxMinutes === undefined, 'set maxMinutes or maxSeconds, not both')
    .transform(({ maxSeconds, ...c }) => (maxSeconds === undefined ? c : { ...c, maxMinutes: maxSeconds / 60 }))
    .pipe(s.partial().required({ run: true }).strict());

const Epic = z
  .object({
    maxParallelStories: z.number().int().min(1).max(10),
    storySpecApproval: z.enum(SPEC_APPROVAL_MODES),
    maxConflictRounds: z.number().int().min(0).max(5),
    storyPr: z.enum(STORY_PR_MODES),
    autoSplit: z.boolean(),
    commitStorySpecs: z.boolean(),
  })
  .strict();

const Settings = z.object({
  specApproval: z.enum(SPEC_APPROVAL_MODES),
  questionTimeoutMinutes: z
    .number()
    .int()
    .min(0)
    .max(7 * 24 * 60),
  specPath: z
    .string()
    .min(1)
    .refine((p) => !p.startsWith('/') && !p.split('/').includes('..'), 'use a relative path in the repository')
    // Stricter than PROTECTED_DIRS: all of .github/ is refused, not only .github/workflows/.
    .refine((p) => !PROTECTED_TOP_DIRS.some((d) => p.startsWith(`${d}/`)), 'the agents must not change this folder'),
  maxFixRounds: z.number().int().min(0).max(10),
  maxSpecChanges: z.number().int().min(0).max(10),
  maxPrRounds: z.number().int().min(0).max(10),
  maxConflictRounds: z.number().int().min(0).max(5),
  prConflict: z.enum(PR_CONFLICT_MODES),
  prClosedDays: z.number().int().min(1).max(90),
});

const steps = <S extends z.ZodType>(s: S) =>
  z.object({ spec: s, code: s, review: s, qa: s, triage: s, plan: s }).strict();

export const PipelineLayer = Settings.partial()
  .extend({
    check: Check.partial().strict().optional(),
    prepare: Prepare.partial().strict().optional(),
    steps: steps(Step.partial().strict().optional()).partial().optional(),
    epic: Epic.partial().strict().optional(),
  })
  .strict();
export type PipelineLayer = z.infer<typeof PipelineLayer>;

/** .ai-factory/pipeline.yaml. Here a check or a preparation must have "run". */
export const PipelineFile = PipelineLayer.extend({
  version: z.literal(1),
  check: fileScript(Check).optional(),
  prepare: fileScript(Prepare).optional(),
}).strict();

export const MergedPipeline = Settings.extend({
  check: Check,
  prepare: Prepare,
  steps: steps(Step),
  epic: Epic,
}).strict();
export type MergedPipeline = z.infer<typeof MergedPipeline>;

/**
 * The highest values of the merged pipeline of a repository. null: only the limits of the schema.
 * The keys are the same as in the pipeline, so overLimits() compares them by path.
 */
const cap = z.number().positive().nullable();
const roundCap = z.number().int().min(0).nullable();
const StepLimits = z.object({ maxMinutes: cap, maxCostUsd: cap }).strict();
export const PipelineLimits = z
  .object({
    maxFixRounds: roundCap,
    maxSpecChanges: roundCap,
    maxPrRounds: roundCap,
    maxConflictRounds: roundCap,
    check: z.object({ maxMinutes: cap }).strict(),
    prepare: z.object({ maxMinutes: cap }).strict(),
    steps: steps(StepLimits),
    epic: z.object({ maxParallelStories: roundCap, maxConflictRounds: roundCap }).strict(),
  })
  .strict();
export type PipelineLimits = z.infer<typeof PipelineLimits>;

/** The texts of the values that are above their limits, for example "steps.code.maxCostUsd is 50 (limit 20)". */
export function overLimits(value: unknown, limit: unknown, path: string[] = []): string[] {
  if (typeof limit === 'number') {
    return typeof value === 'number' && value > limit ? [`${path.join('.')} is ${value} (limit ${limit})`] : [];
  }
  if (typeof limit !== 'object' || limit === null) return [];
  return Object.entries(limit).flatMap(([k, l]) =>
    overLimits((value as Record<string, unknown> | undefined)?.[k], l, [...path, k]),
  );
}
