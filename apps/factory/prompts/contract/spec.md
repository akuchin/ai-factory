---
description: The contract of the spec step. The result files of the spec step.
vars: [hasComments, hasWith, hasSpecBase, specBaseShort, defaultBranch]
---
Output:
- /work/out/spec.md: the full spec in Markdown. You can add Mermaid diagrams in ```mermaid blocks.
  Before the end of the run, run: mermaid-check /work/out/spec.md. Fix each diagram that it reports.
- The spec starts with the section "## Summary", before all other sections. A person reads only this section
  to find a wrong approach and to reject the spec quickly. Write 5 to 10 short lines in plain words:
  the problem, the idea of the solution, the main changes (files, modules, data), what does not change,
  and the risks or the assumptions. Use no requirement IDs and no code. Update it in each spec version.
{{#hasComments}}
- /work/out/replies.json: one reply for each comment: [{"id": 12, "reply": "Changed R2: ..." }].
  Write what you changed, or why you did not change the spec.
{{/hasComments}}
{{#hasWith}}
- Examine the repositories that the issue touches. In the spec, write which repository each change goes to.
{{/hasWith}}
- Do not change the code. Do not commit.
{{#hasSpecBase}}
- The base branch moved after the last spec version. Examine only the changes: git diff {{specBaseShort}} origin/{{defaultBranch}}
{{/hasSpecBase}}
