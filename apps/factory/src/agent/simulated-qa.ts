import { simOutcome } from './sim-script';
import { blockingCount, stepReport, type SimulatedRole } from './simulated-role';

export const simulatedQaRole: SimulatedRole = {
  keepsNotes: true,
  actions: () => [
    { kind: 'think', text: 'I list the requirements of the spec and the issue.' },
    { kind: 'tool', name: 'Read', input: 'out/spec.md', output: 'R1..R4' },
    { kind: 'tool', name: 'Grep', input: '@Test src/test', output: '14 tests' },
    { kind: 'think', text: 'I map each requirement to the tests.' },
  ],
  findings: (input, script) => {
    if (simOutcome(script, 'qa', input.round) !== 'changes') return [];
    return [
      {
        source: 'qa',
        severity: 'blocking',
        title: 'No test for requirement R3 (input with only spaces)',
        detail: 'The spec lists R3. No test in ParserTest covers it.',
      },
    ];
  },
  summary: (_input, findings) => {
    const blocking = blockingCount(findings);
    return blocking ? `Found ${blocking} requirements with no test.` : 'All requirements have tests.';
  },
  outputs: stepReport,
};
