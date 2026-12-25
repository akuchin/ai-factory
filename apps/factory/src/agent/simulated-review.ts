import type { Finding } from '@ai-factory/shared';
import { simOutcome } from './sim-script';
import { blockingCount, stepReport, type SimulatedRole } from './simulated-role';

export const simulatedReviewRole: SimulatedRole = {
  keepsNotes: true,
  actions: () => [
    { kind: 'think', text: 'I review the diff of the branch with no context from the code agent.' },
    {
      kind: 'tool',
      name: 'Bash',
      input: 'git diff origin/main...HEAD --stat',
      output: '3 files changed, 89 insertions(+), 4 deletions(-)',
    },
    { kind: 'tool', name: 'Read', input: 'src/main/kotlin/Parser.kt', output: '239 lines' },
    { kind: 'think', text: 'I compare the change with the spec.' },
  ],
  findings: (input, script) => {
    const out: Finding[] = [
      {
        source: 'review',
        severity: 'minor',
        title: 'Rename variable `tmp` to `parsedLine`',
        file: 'src/main/kotlin/Parser.kt',
        line: 42,
      },
    ];
    if (simOutcome(script, 'review', input.round) === 'changes') {
      out.push({
        source: 'review',
        severity: 'blocking',
        title: 'The parser ignores an empty input',
        detail: 'parse("") returns null. The spec says that it must return an empty list.',
        file: 'src/main/kotlin/Parser.kt',
        line: 17,
      });
    }
    return out;
  },
  summary: (_input, findings) => {
    const blocking = blockingCount(findings);
    return blocking ? `Requested changes: ${blocking} blocking findings.` : `Approved with ${findings.length} notes.`;
  },
  outputs: stepReport,
};
