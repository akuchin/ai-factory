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
  /**
   * The files in /work/in that the agent reads, for example "spec.md". The prompt lists only these files.
   * prompts/inputs.yaml must have a text for each one.
   */
  inputs: string[];
  /** Spec step: the default branch moved after the last spec version. */
  specBase: { old: string; current: string } | null;
  /**
   * The project secrets of the step: the paths of the files and the names of the variables, for example "$API_TOKEN".
   */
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
 * Keep the logic in toVars(): a template only inserts values and shows or hides one line.
 */
export const PromptVars = z.strictObject({
  branch: z.string().describe('The task branch, for example factory/7-add-login.'),
  defaultBranch: z.string().describe('The base branch of the main repository, without "origin/".'),
  round: z.number().int().describe('The fix round. 0 is the first code run.'),
  isFixRound: z.boolean().describe('True if round is more than 0.'),
  isQa: z.boolean().describe('True for the QA step. The review step and the QA step have the same contract file.'),
  hasCheck: z.boolean().describe('/work/in/check.sh is available: the check of the project.'),
  hasComments: z.boolean().describe('Spec step: /work/in/comments.json is available: the open review comments.'),
  hasSpecBase: z.boolean().describe('Spec step: the base branch moved after the last spec version.'),
  specBaseShort: z
    .string()
    .describe(
      'Spec step: the first 12 characters of the commit of the last spec version. Empty if hasSpecBase is false.',
    ),
  secretList: z
    .string()
    .describe('The paths and the variable names of the project secrets, separated by ", ". Never the values.'),
  hasWith: z.boolean().describe('The task has more repositories.'),
  with: z.array(WithRepo).describe('The more repositories of the task. Each item has repo, path, and defaultBranch.'),
});
export type PromptVars = z.infer<typeof PromptVars>;

export type VarName = keyof PromptVars;

/** The names that a section over a list item can use, for each list variable. */
export const LIST_ITEM_VARS: Partial<Record<VarName, string[]>> = { with: Object.keys(WithRepo.shape) };

export function toVars(c: PromptContext): PromptVars {
  const withRepos = c.with ?? [];
  return PromptVars.parse({
    branch: c.branch,
    defaultBranch: c.defaultBranch,
    round: c.round,
    isFixRound: c.round > 0,
    isQa: c.role === 'qa',
    hasCheck: c.inputs.includes('check.sh'),
    hasComments: c.inputs.includes('comments.json'),
    hasSpecBase: c.specBase !== null,
    specBaseShort: c.specBase ? c.specBase.old.slice(0, 12) : '',
    secretList: (c.secrets ?? []).join(', '),
    hasWith: withRepos.length > 0,
    with: withRepos.map((w) => ({ repo: w.repo, path: w.path, defaultBranch: w.defaultBranch })),
  });
}

/** The Markdown table of the variables for docs/PROMPTS.md. */
export function varsTable(): string {
  const rows = Object.entries(PromptVars.shape).map(([name, s]) => `| \`${name}\` | ${s.description ?? ''} |`);
  return ['| Variable | Description |', '| --- | --- |', ...rows].join('\n');
}
