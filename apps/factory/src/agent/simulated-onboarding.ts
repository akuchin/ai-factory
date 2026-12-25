import { noFindings, type SimulatedRole } from './simulated-role';

export const simulatedOnboardingRole: SimulatedRole = {
  keepsNotes: false,
  actions: () => [
    { kind: 'think', text: 'I look for the build and test commands of the project.' },
    { kind: 'exec', cmd: ['./gradlew', 'test'], stdout: ['BUILD SUCCESSFUL in 11s'] },
  ],
  findings: noFindings,
  summary: () => 'Wrote .ai-factory/.',
  outputs: (input) => {
    const feedback = input.onboarding?.feedback;
    const marker = feedback && 'smoke' in feedback ? '' : '# sim-env:check-fail\n';
    const report = {
      problems: [],
      decisions: [{ title: 'Time limit of the check', detail: 'Selected 10 minutes: the tests are short.' }],
    };
    const files = {
      'out/ai-factory/pipeline.yaml': 'version: 1\ncheck:\n  run: .ai-factory/check.sh\n  maxMinutes: 10\n',
      'out/ai-factory/check.sh': `#!/bin/sh\nset -eu\n${marker}./gradlew test\n`,
      'out/report.json': JSON.stringify(report),
    };
    return { files };
  },
};
