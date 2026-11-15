import type { StepRole } from '@ai-factory/shared';

/**
 * The prompt of a step has two parts:
 * - the contract: the folders, the result files, and the rules. Only the factory writes it.
 * - the role text: how to do the work. `instructions` in .ai-factory/pipeline.yaml replaces it.
 * `extraInstructions` goes at the end.
 *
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
  instructions?: string;
  extraInstructions?: string;
  /** More repositories of the task, in /work/repo/<path>. */
  with?: { repo: string; path: string; defaultBranch: string }[];
}

const COMMON = `You are an agent of AI Factory. AI Factory moves a GitHub issue to a pull request.
You run headless in a disposable container. No person answers questions during the run: decide yourself.

Files:
- /work/repo: the Git repository. Your current folder.
- /work/in: the input from the factory. Read only.
- /work/out: your result. The factory reads only this folder after the run.

Rules:
- You have no GitHub access. Do not push, do not open a PR, and do not call the GitHub API. The factory does this.
- Do not change files in .ai-factory/ or .github/workflows/. The factory refuses a change in these folders.
- Do not print secrets or environment variables.
- At the end, write /work/out/result.json:
  {"outcome": "succeeded" | "failed" | "blocked", "summary": "one or two sentences", "error": "only if not succeeded"}
  "failed" means that you could not do the work. "blocked" means that the spec cannot be done as written.`;

const NOTES = `Notes file: /work/out/notes.md is your memory for the next runs of this task.
Write in it the related files, your findings, and the reasons for your decisions. Keep it short: 30 lines or less.
The next run gets it as /work/in/notes.md.`;

function inputList(c: PromptContext): string {
  const lines = ['- /work/in/issue.md: the issue text and its comments.'];
  if (c.hasSpec) {
    lines.push(c.role === 'spec' ? '- /work/in/spec.md: the last spec version.' : '- /work/in/spec.md: the approved spec.');
  }
  if (c.hasNotes) lines.push('- /work/in/notes.md: the notes of the earlier runs of this task.');
  if (c.hasFindings) lines.push('- /work/in/findings.json: the blocking findings of the last round. Fix each one.');
  if (c.comments) lines.push(`- /work/in/comments.json: ${c.comments} review comments on the spec. Each one has an id, the block text, and the comment. A comment with an empty block text is about the whole spec.`);
  if (c.hasProblem) lines.push('- /work/in/problem.md: a problem that the developer found in the approved spec, with a proposed change.');
  if (c.specBase) lines.push('- /work/in/spec-base.txt: the commit of the last spec version and the current commit of the base branch.');
  if (c.hasInstruction) lines.push('- /work/in/instruction.md: an instruction of a person that solves a problem of the spec. It has priority over the spec.');
  if (c.hasCheck) lines.push('- /work/in/check.sh: the check of the project. The factory runs the same script after your run.');
  if (c.hasPrepare) {
    lines.push('- /work/in/prepare.sh: the preparation of the project. The factory ran it before your run: the tools and dependencies are ready. Do not run it again.');
  }
  if (c.secrets?.length) {
    lines.push(
      `- Project secrets: ${c.secrets.join(', ')}. The tools of the project use them. Do not print, copy, or commit their values.`,
    );
  }
  return `Input:\n${lines.join('\n')}`;
}

/** The "with" repositories of the task. Empty text if the task has only one repository. */
function withText(c: PromptContext): string {
  if (!c.with?.length) return '';
  const lines = c.with.map((w) => `- /work/repo/${w.path}: ${w.repo}. The base branch is origin/${w.defaultBranch}.`);
  const rules =
    c.role === 'code'
      ? [
          'Change a repository only if the task needs it. Run git in the folder of the repository that you change,',
          `and commit there on the branch ${c.branch}. The factory opens a PR in each repository that has new commits.`,
        ]
      : c.role === 'spec'
        ? ['Examine the repositories that the issue touches. In the spec, write which repository each change goes to.']
        : [
            'See the change in each repository:',
            ...c.with.map((w) => `  git -C /work/repo/${w.path} diff origin/${w.defaultBranch}...HEAD`),
          ];
  return `More repositories of this task. Each one is a separate Git checkout on the branch ${c.branch}.
They are not files of the main repository in /work/repo.
${lines.join('\n')}
${rules.join('\n')}`;
}

/** The part of the prompt that a project cannot change. */
function contract(c: PromptContext): string {
  switch (c.role) {
    case 'spec': {
      const out = [
        '- /work/out/spec.md: the full spec in Markdown. You can add Mermaid diagrams in ```mermaid blocks.',
        '  Before the end of the run, run: mermaid-check /work/out/spec.md. Fix each diagram that it reports.',
        '- The spec starts with the section "## Summary", before all other sections. A person reads only this section',
        '  to find a wrong approach and to reject the spec quickly. Write 5 to 10 short lines in plain words:',
        '  the problem, the idea of the solution, the main changes (files, modules, data), what does not change,',
        '  and the risks or the assumptions. Use no requirement IDs and no code. Update it in each spec version.',
      ];
      if (c.comments) {
        out.push(
          '- /work/out/replies.json: one reply for each comment: [{"id": 12, "reply": "Changed R2: ..." }].',
          '  Write what you changed, or why you did not change the spec.',
        );
      }
      const base = c.specBase
        ? `\nThe base branch moved after the last spec version. Examine only the changes: git diff ${c.specBase.old.slice(0, 12)} origin/${c.defaultBranch}\n`
        : '';
      return `Output:\n${out.join('\n')}\n- Do not change the code. Do not commit.\n${base}`;
    }
    case 'code': {
      const lines = [
        `You are on the branch ${c.branch}. The base branch is origin/${c.defaultBranch}.`,
        '- Commit your work on the branch with clear commit messages. Do not change the Git author. Do not add a Co-Authored-By line.',
        '- Do not rewrite the commits of earlier runs.',
        '- If a requirement is not possible, or two requirements conflict, stop and write "blocked" in result.json.',
        '  Explain the problem and propose a spec change in /work/out/problem.md. Commit the work that you have.',
        '- In the "summary" of result.json, list the differences from the spec, if there are any.',
      ];
      if (c.hasCheck) {
        lines.push('- Before the end of your work, run: sh /work/in/check.sh. It must exit with code 0. The factory runs it again after your run.');
      }
      lines.push('- Optional: /work/out/evidence.md: the evidence of your checks in Markdown, for example a table. The PR shows it.');
      if (c.round > 0) lines.push(`This is fix round ${c.round}. Fix the findings in /work/in/findings.json. Do not change other things.`);
      return lines.join('\n');
    }
    case 'review':
    case 'qa':
      return `You are on the branch ${c.branch}. See the change with: git diff origin/${c.defaultBranch}...HEAD
- Do not change the code. Do not commit.
- Write /work/out/findings.json: a JSON array. Each item:
  {"severity": "blocking" | "major" | "minor" | "info", "title": "...", "detail": "...", "file": "path", "line": 1}
  Write [] if you have no findings.${
        c.role === 'qa' ? '\n- Optional: /work/out/evidence.md: the evidence of your checks in Markdown, for example a table. The PR shows it.' : ''
      }`;
  }
}

/** The default role text. A project can replace it with `instructions`. */
export function defaultRoleText(role: StepRole): string {
  switch (role) {
    case 'spec':
      return `Your role: spec writer.

1. Read the issue. Examine the code that the issue touches.
2. Write the spec. Use these sections: Summary, Goal, Current behavior, Required behavior,
   Requirements (numbered R1, R2, ...; each one can be tested), Design, Tests, Out of scope.
3. If there are review comments, change the spec for each one, or explain why not in the reply.
   A comment with an empty "blockText" is about the whole spec, not about one block. Treat it like the other comments.
4. If there is a problem report, change the spec to solve the problem. Keep the other requirements.`;
    case 'code':
      return `Your role: developer.

1. Implement the spec. Keep the change small and in the style of the project.
2. Add or change tests for each requirement of the spec.
3. Find the build and test commands of the project (README, CLAUDE.md or AGENTS.md, CI files). Run the tests that the change touches.
   If the tests fail, fix the code. If you cannot fix them, write "failed" in result.json.
4. A small difference from the spec is not a problem: the spec does not define a detail, or a detail needs a small change.
   Continue, and list the difference in the summary.
   A blocking problem: a requirement is not possible, or two requirements conflict. Then write "blocked".`;
    case 'review':
      return `Your role: code reviewer. You have no context from the developer.

1. Compare the change with the spec and the issue.
2. Look for bugs, missing error handling, security problems, and code that does not follow the project style.
3. Use "blocking" only for a bug or a requirement of the spec that the change does not meet.`;
    case 'qa':
      return `Your role: QA engineer. You do not write code.

1. List the requirements of the spec and the issue.
2. For each requirement, find the tests that check it.
3. Write one finding for each requirement that has no test, with the cases to test in "detail".
4. Use "blocking" only for a main requirement with no test.`;
  }
}

export function buildPrompt(c: PromptContext): string {
  const parts = [COMMON, c.instructions?.trim() || defaultRoleText(c.role), inputList(c), contract(c)];
  const more = withText(c);
  if (more) parts.push(more);
  if (c.role === 'spec' || c.role === 'code') parts.push(NOTES);
  if (c.extraInstructions?.trim()) parts.push(`Project rules:\n${c.extraInstructions.trim()}`);
  return parts.join('\n\n');
}
