import type { AgentRole } from '../agent/types';
import { z } from 'zod';

export interface PromptContext {
  role: AgentRole;
  branch: string;
  defaultBranch: string;
  round: number;
  inputs: string[];
  specBase: { old: string; current: string } | null;
  secrets?: string[];
  mcp?: { name: string; tools: string[] | null }[];
  instructions?: string;
  extraInstructions?: string;
  with?: { repo: string; path: string; defaultBranch: string; description?: string | null }[];
  selectsRepos?: boolean;
  asksRepos?: boolean;
  missingWith?: { repo: string; path: string; description?: string | null }[];
  splitCheck?: boolean;
  screenshots?: boolean;
  mergeBase?: boolean;
  commitPrefix?: string;
  shallowRoot?: string;
}

const WithRepo = z.object({
  repo: z.string().describe('The repository, for example acme/api.'),
  path: z.string().describe('The folder of the checkout in /work/repo.'),
  defaultBranch: z.string().describe('The base branch of this repository, without "origin/".'),
  description: z.string().describe('What the repository is for. Empty if it has no description.'),
});

export const PromptVars = z.strictObject({
  branch: z.string().describe('The task branch, for example factory/7-add-login.'),
  defaultBranch: z.string().describe('The base branch of the main repository, without "origin/".'),
  round: z.number().int().describe('The fix round. 0 is the first code run.'),
  isFixRound: z.boolean().describe('True if round is more than 0.'),
  isQa: z.boolean().describe('True for the QA step. The review step and the QA step have the same contract file.'),
  hasScreenshots: z.boolean().describe('Code step and QA step: screenshots are on (screenshots.maxCount is not 0).'),
  hasCheck: z.boolean().describe('/work/in/check.sh is available: the check of the project.'),
  hasComments: z.boolean().describe('Spec step: /work/in/comments.json is available: the open review comments.'),
  hasPrReview: z.boolean().describe('/work/in/pr-review.json is available: the "Request changes" review of the PR.'),
  hasCiFailures: z.boolean().describe('/work/in/ci-failures.md is available: the failed CI checks of the PR.'),
  hasPrTests: z
    .boolean()
    .describe('QA step: /work/in/pr-tests.json is available: the tests that the reviewer of the PR asked for.'),
  hasSpecBase: z.boolean().describe('Spec step: the base branch moved after the last spec version.'),
  specBaseShort: z
    .string()
    .describe(
      'Spec step: the first 12 characters of the commit of the last spec version. Empty if hasSpecBase is false.',
    ),
  secretList: z
    .string()
    .describe('The paths and the variable names of the project secrets, separated by ", ". Never the values.'),
  mcpList: z
    .string()
    .describe('The MCP servers of the step as "name (tool, tool)" or "name (all tools)", separated by ", ".'),
  selectsRepos: z
    .boolean()
    .describe('Spec step and plan step with withSelection "spec": the agent writes out/repos.json.'),
  asksRepos: z
    .boolean()
    .describe(
      'Code, review, QA, and triage step with withSelection "spec" and a missing repository: the agent may ask.',
    ),
  missingWith: z
    .array(WithRepo.pick({ repo: true, path: true, description: true }))
    .describe('The more repositories that are not in this run. Each item has repo, path, and description.'),
  hasWith: z.boolean().describe('The task has more repositories.'),
  isSplitCheck: z
    .boolean()
    .describe('Plan step: the task is not an epic yet. One story keeps it a task, more stories make it an epic.'),
  isMergeRound: z
    .boolean()
    .describe(
      'Code step: a conflict round. The branch has a merge conflict with the base branch, and the agent merges it first.',
    ),
  commitPrefix: z
    .string()
    .describe(
      'The task prefix that each commit message must start with. With no pattern: the issue key for a Jira task, and empty for a GitHub task.',
    ),
  isShallow: z.boolean().describe('The history of the repositories is shallow (pipeline setting history: shallow).'),
  shallowRoot: z
    .string()
    .describe(
      'The first 7 characters of the oldest commit of the first shallow repository. Empty if isShallow is false.',
    ),
  with: z
    .array(WithRepo)
    .describe('The more repositories of the task. Each item has repo, path, defaultBranch, and description.'),
});
export type PromptVars = z.infer<typeof PromptVars>;

export type VarName = keyof PromptVars;

export const LIST_ITEM_VARS: Partial<Record<VarName, string[]>> = {
  with: Object.keys(WithRepo.shape),
  missingWith: ['repo', 'path', 'description'],
};

export function toVars(c: PromptContext): PromptVars {
  const withRepos = c.with ?? [];
  return PromptVars.parse({
    branch: c.branch,
    defaultBranch: c.defaultBranch,
    round: c.round,
    isFixRound: c.round > 0,
    isQa: c.role === 'qa',
    hasCheck: c.inputs.includes('check.sh'),
    hasScreenshots: (c.role === 'code' || c.role === 'qa') && (c.screenshots ?? false),
    hasComments: c.inputs.includes('comments.json'),
    hasPrReview: c.inputs.includes('pr-review.json'),
    hasCiFailures: c.inputs.includes('ci-failures.md'),
    hasPrTests: c.inputs.includes('pr-tests.json'),
    hasSpecBase: c.specBase !== null,
    specBaseShort: c.specBase ? c.specBase.old.slice(0, 12) : '',
    secretList: (c.secrets ?? []).join(', '),
    mcpList: (c.mcp ?? []).map((s) => `${s.name} (${s.tools ? s.tools.join(', ') : 'all tools'})`).join(', '),
    selectsRepos: c.selectsRepos ?? false,
    asksRepos: c.asksRepos ?? false,
    missingWith: (c.asksRepos ? (c.missingWith ?? []) : []).map((w) => ({
      repo: w.repo,
      path: w.path,
      description: w.description ?? '',
    })),
    hasWith: withRepos.length > 0,
    isSplitCheck: c.splitCheck ?? false,
    isMergeRound: c.mergeBase ?? false,
    commitPrefix: c.commitPrefix ?? '',
    isShallow: Boolean(c.shallowRoot),
    shallowRoot: c.shallowRoot ?? '',
    with: withRepos.map((w) => ({
      repo: w.repo,
      path: w.path,
      defaultBranch: w.defaultBranch,
      description: w.description ?? '',
    })),
  });
}

export function varsTable(): string {
  const rows = Object.entries(PromptVars.shape).map(([name, s]) => `| \`${name}\` | ${s.description ?? ''} |`);
  return ['| Variable | Description |', '| --- | --- |', ...rows].join('\n');
}
