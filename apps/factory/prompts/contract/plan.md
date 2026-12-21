---
description: The contract of the plan step of an epic. The result files of the plan step.
vars: [hasComments, selectsRepos, hasSpecBase, specBaseShort, defaultBranch, isSplitCheck]
---
{{#isSplitCheck}}
This task is not an epic yet. First decide if it needs more than one pull request.
If one code run of an agent can do and check the work, write exactly one story: the factory then does the task
as usual and does not show your plan. Split only when one code run cannot do the work, or the risk is too high.
The size of the diff alone is not a reason to split.
{{/isSplitCheck}}
Output:
- /work/out/plan.md: the plan in Markdown. It starts with "## Summary": the problem, the idea of the solution,
  and the order of the stories, in not more than 15 lines, for a person who does not know the code.
  Then one section for each story with its goal, its changes, and its acceptance criteria.
  Add a Mermaid graph of the stories and their dependencies in a ```mermaid block.
  Before the end of the run, run: mermaid-check /work/out/plan.md. Fix each diagram that it reports.
- /work/out/plan.json: the stories for the factory, in the order of the work:
  {"stories": [{"key": "db-schema", "title": "...", "body": "...", "acceptance": ["..."],
    "dependsOn": [], "areas": ["src/db"]}]}
  - "key": 1 to 40 lowercase letters, digits, and "-". Unique in the plan. It is a part of the branch name.
    Do not use the keys "sync" and "plan", or a key of the form "fix-" or "sync-" and digits only (for example
    "fix-2"). The factory uses them for its own items.
  - "title": one line. "body": the full task of the story in Markdown. The spec agent of the story reads only
    this text, the epic issue, and the plan, so write all that the story needs.
  - "acceptance": the checks that tell that the story is done.
  - "dependsOn": the keys of the stories that must be merged before this story starts. No cycles.
  - "areas": the folders or files where the story makes large changes. Two stories with a common area do not run
    at the same time, so each area can make the epic slower. Use the smallest folder or file that contains the change.
    Do not write a file where the story only adds a few lines: a module list (lib.rs, mod.rs, index.ts), a registry,
    a route table, a menu, a configuration file, or a shared document (CLAUDE.md, README.md). The factory merges the
    epic branch into a story PR with a conflict, so small common changes do not need an area.
{{#selectsRepos}}
  - "repos": optional. The `path` values of the more repositories that the story needs, for example ["api"].
    The runs of the story get only these repositories, the repositories that are always in a run, and the repositories
    that already have commits of the task. Write no key if the story needs all repositories.
{{/selectsRepos}}
  The factory refuses a plan.json that is not correct. The plan.md and plan.json must tell the same stories.
- In the "summary" of result.json, write one or two plain sentences: the number of stories and the order.
- /work/out/questions.json: the open questions. Always write this file. The factory ignores it for a split run with one story. Write [] if you have no open questions.
  A question is open when the issue, the code, and the comments do not give the answer, and two answers give
  different plans. Do not ask about a detail that you can decide from the code or the conventions of the repository.
  Format: [{"id": "q1", "question": "...", "options": ["...", "..."], "recommended": 0}].
  Each question has 2 to 5 options. "recommended" is the index of the option that you recommend.
  Write the plan with the recommended option. The factory can approve the plan with the recommended options
  when nobody answers. Write each option so that a person who does not know the code can select it,
  and tell what changes in the result.
  A decision that you took with no question goes to "Risks and assumptions" in the Summary.
{{#hasComments}}
- /work/out/replies.json: one reply for each comment: [{"id": 12, "reply": "Split the story api into two: ..." }].
  Write what you changed, or why you did not change the plan.
{{/hasComments}}
- Do not change the code. Do not commit.
{{#hasSpecBase}}
- The base branch moved after the last plan version. Examine only the changes: git diff {{specBaseShort}} origin/{{defaultBranch}}
{{/hasSpecBase}}
