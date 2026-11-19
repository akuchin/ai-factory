import { MODEL_TIERS, SPEC_APPROVAL_MODES, STORY_PR_MODES } from '@ai-factory/shared';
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

/** No "run": no script. A layer can give maxSeconds for the "run" of a later layer. */
const script = (maxSeconds: number) =>
  z
    .object({
      /** A script in .ai-factory/ or one shell command. */
      run: z.string().min(1).optional(),
      maxSeconds: z.number().int().positive().max(maxSeconds),
    })
    .strict();
const Check = script(4 * 3600);
const Prepare = script(3600);

const Epic = z
  .object({
    maxParallelStories: z.number().int().min(1).max(10),
    storySpecApproval: z.enum(SPEC_APPROVAL_MODES),
    maxConflictRounds: z.number().int().min(0).max(5),
    storyPr: z.enum(STORY_PR_MODES),
    autoSplit: z.boolean(),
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
  check: Check.partial().required({ run: true }).strict().optional(),
  prepare: Prepare.partial().required({ run: true }).strict().optional(),
}).strict();

export const MergedPipeline = Settings.extend({
  check: Check,
  prepare: Prepare,
  steps: steps(Step),
  epic: Epic,
}).strict();
export type MergedPipeline = z.infer<typeof MergedPipeline>;
