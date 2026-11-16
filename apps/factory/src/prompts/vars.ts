import type { StepRole } from '@ai-factory/shared';
import { z } from 'zod';

/**
 * The facts of one run that the agent gives to the prompt service.
 * The agent works in /work/repo. The factory puts the input in /work/in and takes the result from /work/out.
 */
export interface PromptContext {
  role: StepRole;
  branch: string;
  defaultBranch: string;
  round: number;
  hasSpec: boolean;
  hasNotes: boolean;
  hasFindings: boolean;
  /** Spec step: the number of open comments in /work/in/comments.json. */
  comments: number;
  /** Spec step: a problem report of the code step is in /work/in/problem.md. */
  hasProblem: boolean;
  /** Spec step: the default branch moved after the last spec version. */
  specBase: { old: string; current: string } | null;
  /** Code step: the instruction of a person is in /work/in/instruction.md. */
  hasInstruction: boolean;
  /** Code step: the check of the project is in /work/in/check.sh. */
  hasCheck: boolean;
  /** The factory ran the prepare script of the project before the run. */
  hasPrepare?: boolean;
  /** The project secrets of the step: the paths of the files and the names of the variables, for example "$API_TOKEN". */
  secrets?: string[];
  /** `instructions` of the step in .ai-factory/pipeline.yaml. It replaces the role file. It is not a template. */
  instructions?: string;
  /** `extraInstructions` of the step in .ai-factory/pipeline.yaml. It is not a template. */
  extraInstructions?: string;
  /** More repositories of the task, in /work/repo/<path>. */
  with?: { repo: string; path: string; defaultBranch: string }[];
}

const WithRepo = z.object({
  repo: z.string().describe('The repository, for example acme/api.'),
  path: z.string().describe('The folder of the checkout in /work/repo.'),
  defaultBranch: z.string().describe('The base branch of this repository, without "origin/".'),
});

/**
 * The catalog of the template variables. A template can use only these names.
 * Each description goes to docs/PROMPTS.md. A test makes sure that the document has the same table.
 * Keep the logic in toVars(): a template only inserts values and shows or hides lines.
 */
export const PromptVars = z.strictObject({
  role: z.enum(['spec', 'code', 'review', 'qa']).describe('The role of the step.'),
  isSpec: z.boolean().describe('True for the spec step.'),
  isCode: z.boolean().describe('True for the code step.'),
  isQa: z.boolean().describe('True for the QA step.'),
  isCheckRole: z.boolean().describe('True for the review step and the QA step.'),
  branch: z.string().describe('The task branch, for example factory/7-add-login.'),
  defaultBranch: z.string().describe('The base branch of the main repository, without "origin/".'),
  round: z.number().int().describe('The fix round. 0 is the first code run.'),
  isFixRound: z.boolean().describe('True if round is more than 0.'),
  hasSpec: z.boolean().describe('/work/in/spec.md is available: the last spec version (spec step) or the approved spec.'),
  hasNotes: z.boolean().describe('/work/in/notes.md is available: the notes of the earlier runs.'),
  writesNotes: z.boolean().describe('The step writes /work/out/notes.md: the spec step and the code step.'),
  hasFindings: z.boolean().describe('/work/in/findings.json is available: the blocking findings of the last round.'),
  comments: z.number().int().describe('Spec step: the number of open review comments in /work/in/comments.json.'),
  hasComments: z.boolean().describe('Spec step: comments is more than 0.'),
  hasProblem: z.boolean().describe('Spec step: /work/in/problem.md is available: a problem report of the code step.'),
  hasSpecBase: z.boolean().describe('Spec step: the base branch moved after the last spec version.'),
  specBaseShort: z.string().describe('Spec step: the first 12 characters of the commit of the last spec version. Empty if hasSpecBase is false.'),
  hasInstruction: z.boolean().describe('Code step: /work/in/instruction.md is available: an instruction of a person.'),
  hasCheck: z.boolean().describe('/work/in/check.sh is available: the check of the project.'),
  hasPrepare: z.boolean().describe('The factory ran /work/in/prepare.sh before the run.'),
  hasSecrets: z.boolean().describe('The step gets project secrets.'),
  secretList: z.string().describe('The paths and the variable names of the project secrets, separated by ", ". Never the values.'),
  hasWith: z.boolean().describe('The task has more repositories.'),
  with: z.array(WithRepo).describe('The more repositories of the task. Each item has repo, path, and defaultBranch.'),
  roleText: z.string().describe('Only in run.md. The role file, or the "instructions" of the project. Inserted as plain text.'),
  extraInstructions: z.string().describe('Only in run.md. The "extraInstructions" of the project, or empty. Inserted as plain text.'),
});
export type PromptVars = z.infer<typeof PromptVars>;

export type VarName = keyof PromptVars;

/** The names that a section over a list item can use, for each list variable. */
export const LIST_ITEM_VARS: Partial<Record<VarName, string[]>> = { with: Object.keys(WithRepo.shape) };

/** The values of the templates. roleText is empty here: the service sets it. */
export function toVars(c: PromptContext): PromptVars {
  const secrets = c.secrets ?? [];
  const withRepos = c.with ?? [];
  return PromptVars.parse({
    role: c.role,
    isSpec: c.role === 'spec',
    isCode: c.role === 'code',
    isQa: c.role === 'qa',
    isCheckRole: c.role === 'review' || c.role === 'qa',
    branch: c.branch,
    defaultBranch: c.defaultBranch,
    round: c.round,
    isFixRound: c.round > 0,
    hasSpec: c.hasSpec,
    hasNotes: c.hasNotes,
    writesNotes: c.role === 'spec' || c.role === 'code',
    hasFindings: c.hasFindings,
    comments: c.comments,
    hasComments: c.comments > 0,
    hasProblem: c.hasProblem,
    hasSpecBase: c.specBase !== null,
    specBaseShort: c.specBase ? c.specBase.old.slice(0, 12) : '',
    hasInstruction: c.hasInstruction,
    hasCheck: c.hasCheck,
    hasPrepare: c.hasPrepare ?? false,
    hasSecrets: secrets.length > 0,
    secretList: secrets.join(', '),
    hasWith: withRepos.length > 0,
    with: withRepos.map((w) => ({ repo: w.repo, path: w.path, defaultBranch: w.defaultBranch })),
    roleText: '',
    extraInstructions: c.extraInstructions?.trim() ?? '',
  });
}

/** The Markdown table of the variables for docs/PROMPTS.md. */
export function varsTable(): string {
  const rows = Object.entries(PromptVars.shape).map(([name, s]) => `| \`${name}\` | ${s.description ?? ''} |`);
  return ['| Variable | Description |', '| --- | --- |', ...rows].join('\n');
}
