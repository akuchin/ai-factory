---
description: The contract of the onboarding run. The result files.
vars: []
---
The factory reads only these files. It ignores your commits and your changes in /work/repo.
- /work/out/ai-factory/pipeline.yaml
- /work/out/ai-factory/check.sh
- /work/out/ai-factory/prepare.sh (optional)
- /work/out/report.json:
  {"problems": [{"title": "...", "detail": "..."}], "decisions": [{"title": "...", "detail": "..."}]}
  Both lists can be empty. A problem is a thing that is not solved.
- /work/out/result.json

Put no other file in /work/out/ai-factory/. Each file is UTF-8 text of 64 KiB or less. Put no secret value in a file.
To test a script, run it from /work/out/ai-factory/ in /work/repo, for example `sh /work/out/ai-factory/check.sh`.
The scripts are in `.ai-factory/` after the commit: a path in pipeline.yaml starts with `.ai-factory/`.

After your run, the factory commits the files and runs the preparation and the check in a new container.
