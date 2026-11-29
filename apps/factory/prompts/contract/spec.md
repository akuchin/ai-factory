---
description: The contract of the spec step. The result files of the spec step.
vars: [hasComments, hasWith, selectsRepos, hasSpecBase, specBaseShort, defaultBranch, hasPrReview]
---
Output:
- /work/out/spec.md: the full spec in Markdown. You can add Mermaid diagrams in ```mermaid blocks.
  Before the end of the run, run: mermaid-check /work/out/spec.md. Fix each diagram that it reports.
- The spec starts with the section "## Summary", before all other sections. A person reads only this section
  to understand the plan and to reject a wrong approach quickly. This person does not know the code.
  The section has these parts, in this sequence, each as a bold label and a short list:
  - **Problem**: what is wrong now, in one or two lines, as the user or the operator sees it.
  - **Idea**: how the solution works, in two or three lines. Tell the mechanism and why it solves the problem,
    as to a colleague who does not know this code. Do not give names of variables, patterns, or settings.
    Example: "Akamai already has a rule that rejects a list of dangerous paths with 403 before they reach the backend.
    We add the review pages to this list, so the same rule blocks them on all sites."
  - **What the agent will do**: 2 to 6 numbered steps. Each step starts with a verb and tells one change:
    what changes, where (the repository and the file), and why.
    Example: "1. Add the review pages to the list of blocked paths in `rules/constants.py`, so that the edge rejects them."
  - **Result**: the difference after the change, as "before → after", in the words of the user or the operator.
  - **No change**: the parts that a reader can think are touched, but are not.
  - **Risks and assumptions**: one line for each.
  Rules for this section:
  - Explain each internal name (a variable, an environment, a target, an abbreviation) in a few words
    at its first use, or do not use it.
  - Put no details of the tests, the encodings, the edge cases, or the counts of checks here.
    They go to the other sections.
  - Use no requirement IDs and no code blocks. Write not more than 15 lines. Update it in each spec version.
- /work/out/questions.json: the open questions. Always write this file. Write [] if you have no open questions.
  A question is open when the issue, the code, and the comments do not give the answer, and two answers give
  different specs. Do not ask about a detail that you can decide from the code or the conventions of the repository.
  Format: [{"id": "q1", "question": "...", "options": ["...", "..."], "recommended": 0}].
  Each question has 2 to 5 options. "recommended" is the index of the option that you recommend.
  Write the spec with the recommended option. The factory can approve the spec with the recommended options
  when nobody answers. Write each option so that a person who does not know the code can select it,
  and tell what changes in the result.
  A decision that you took with no question goes to "Risks and assumptions" in the Summary.
- In the "summary" of result.json, write one or two plain sentences: what the code step will change, and the result.
  Use no IDs, no patterns, and no counts of checks.
{{#hasComments}}
- /work/out/replies.json: one reply for each comment: [{"id": 12, "reply": "Changed R2: ..." }].
  Write what you changed, or why you did not change the spec.
{{/hasComments}}
{{#hasPrReview}}
- The PR is open, and a reviewer selected "Request changes". /work/in/pr-review.json has the review.
  The approach must change: the triage found remarks of the kind "spec", or the reviewer wrote "factory: spec".
  /work/in/spec.md is the approved spec. Write a new version of it for these remarks. Keep the other requirements.
  Tell the change in "Risks and assumptions" of the Summary. Do not write replies: the code step answers the threads.
{{/hasPrReview}}
{{#hasWith}}
- Examine the repositories that the issue touches. In the spec, write which repository each change goes to.
{{/hasWith}}
{{#selectsRepos}}
- /work/out/repos.json: the repositories that the task needs: a JSON array of the `path` values of the more repositories
  above, for example ["api", "web"]. The main repository is always in the task. Write the repositories that the task
  changes or must read. The later runs get only these repositories, the repositories that are always in a run, and the
  repositories that already have commits of the task. Write no file if the task needs all repositories.
{{/selectsRepos}}
- Do not change the code. Do not commit.
{{#hasSpecBase}}
- The base branch moved after the last spec version. Examine only the changes: git diff {{specBaseShort}} origin/{{defaultBranch}}
{{/hasSpecBase}}
