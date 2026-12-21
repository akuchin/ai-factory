import {
  MODEL_TIERS,
  PR_CONFLICT_MODES,
  PR_CHECKS_MODES,
  SPEC_APPROVAL_MODES,
  STORY_PR_MODES,
  HISTORY_MODES,
  WITH_SELECTIONS,
} from '@ai-factory/shared';
import { z } from 'zod';
import { isReservedTopDir, SecretName } from '../names';

const Step = z
  .object({
    agent: z.string().min(1),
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
    mcp: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits, and dashes'))
      .refine((s) => new Set(s).size === s.length, 'a server is two times in the list')
      .optional(),
  })
  .strict();

const script = (maxMinutes: number) =>
  z
    .object({
      run: z.string().min(1).optional(),
      maxMinutes: z.number().positive().max(maxMinutes),
    })
    .strict();
const Check = script(4 * 60);
const Prepare = script(60);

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
    planApproval: z.enum(SPEC_APPROVAL_MODES),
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
    .refine((p) => !isReservedTopDir(p), 'the agents must not change this folder'),
  commitSpec: z.boolean(),
  baselineCheck: z.boolean(),
  withSelection: z.enum(WITH_SELECTIONS),
  history: z.enum(HISTORY_MODES),
  maxFixRounds: z.number().int().min(0).max(10),
  maxSpecChanges: z.number().int().min(0).max(10),
  maxPrRounds: z.number().int().min(0).max(10),
  maxConflictRounds: z.number().int().min(0).max(5),
  prConflict: z.enum(PR_CONFLICT_MODES),
  prChecks: z.enum(PR_CHECKS_MODES),
  maxCiRounds: z.number().int().min(0).max(10),
  prChecksIgnore: z.array(z.string().min(1)),
  prChecksTimeoutMinutes: z.number().int().min(1).max(1440),
  prChecksNoCheckMinutes: z.number().int().min(1).max(60),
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

export function overLimits(value: unknown, limit: unknown, path: string[] = []): string[] {
  if (typeof limit === 'number') {
    return typeof value === 'number' && value > limit ? [`${path.join('.')} is ${value} (limit ${limit})`] : [];
  }
  if (typeof limit !== 'object' || limit === null) return [];
  return Object.entries(limit).flatMap(([k, l]) =>
    overLimits((value as Record<string, unknown> | undefined)?.[k], l, [...path, k]),
  );
}
