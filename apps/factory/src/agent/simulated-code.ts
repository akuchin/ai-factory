import { failedResult } from './types';
import type { AgentInput, AgentResult } from './types';
import { type SimScript, simOutcome } from './sim-script';
import { attemptIndex, noFindings, stepReport, type SimulatedRole, type SimulatedRun } from './simulated-role';

const enc = new TextEncoder();

export const simulatedCodeRole: SimulatedRole = {
  keepsNotes: true,
  actions: (input, script) => {
    const fail = simOutcome(script, 'code', attemptIndex(input)) === 'fail';
    return [
      {
        kind: 'think',
        text: input.findings.length
          ? `I fix ${input.findings.length} blocking findings from the review round.`
          : 'I read the approved spec and the notes.',
      },
      { kind: 'tool', name: 'Read', input: 'input/notes.md', output: 'notes loaded' },
      { kind: 'tool', name: 'Edit', input: 'src/main/kotlin/Parser.kt', output: '+31 -4' },
      { kind: 'tool', name: 'Write', input: 'src/test/kotlin/ParserTest.kt', output: '+58' },
      {
        kind: 'exec',
        cmd: ['./gradlew', 'test'],
        stdout: fail
          ? [
              '> Task :compileKotlin',
              '> Task :test',
              'ParserTest > emptyInput() FAILED',
              'ParserTest > spaces() FAILED',
              'BUILD FAILED in 9s',
            ]
          : ['> Task :compileKotlin', '> Task :compileTestKotlin', '> Task :test', 'BUILD SUCCESSFUL in 11s'],
        exitCode: fail ? 1 : 0,
      },
      {
        kind: 'tool',
        name: 'Bash',
        input: 'git commit -am "Parse empty input"',
        output: '[factory/12 3f2a1c9] Parse empty input',
      },
    ];
  },
  stop,
  findings: noFindings,
  summary: (input) => {
    if (input.prReview) return `Changed the code for the PR review: ${input.prReview.comments.length} threads.`;
    return input.findings.length
      ? `Fixed ${input.findings.length} findings from round ${input.round - 1}.`
      : 'Implemented the change. 14 tests pass.';
  },
  outputs: (input) => ({ ...stepReport(input), result: { replies: replies(input) } }),
};

function stop({ input, script, notes, usage, emit }: SimulatedRun): AgentResult | null {
  const outcome = simOutcome(script, 'code', attemptIndex(input));
  if (blocked(input, script)) {
    const problem =
      '# Problem in the spec\n\n' +
      'Requirement: R2 says that the parser keeps the old error format.\n\n' +
      'Reason: R3 needs a new field in the same error object. The two requirements conflict.\n\n' +
      'Related code: src/main/kotlin/ParseError.kt:12\n\n' +
      'Proposed spec change: add R5 "The error object has the field \'position\'", ' +
      'and change R2 to keep only the message text.\n';
    emit('agent', {
      type: 'message',
      role: 'assistant',
      text: 'R2 and R3 conflict. I stop and write a problem report.',
    });
    return {
      outcome: 'blocked',
      summary: 'R2 and R3 of the spec conflict.',
      error: 'The spec cannot be done as written (sim:blocked).',
      checkpoint: enc.encode(`${notes}${notes ? '\n' : ''}- code: blocked by a conflict of R2 and R3.`),
      outputs: {},
      findings: [],
      usage,
      problem,
    };
  }
  if (outcome === 'needs_repos') {
    return {
      outcome: 'needs_repos',
      summary: 'The code needs the repository lib.',
      error: 'The agent asks for repositories (sim:needsrepos).',
      checkpoint: null,
      outputs: { 'out/repos.json': enc.encode('["lib"]') },
      findings: [],
      usage,
    };
  }
  if (outcome === 'fail') {
    return failedResult('Simulated failure (sim:fail): 2 tests failed in ParserTest.', {
      summary: 'The tests failed.',
      usage,
    });
  }
  return null;
}

function blocked(input: AgentInput, script: SimScript): boolean {
  return (
    simOutcome(script, 'code', attemptIndex(input)) === 'blocked' &&
    (input.instruction ?? null) === null &&
    !(input.spec ?? '').includes('**R5**')
  );
}

function replies(input: AgentInput): AgentResult['replies'] {
  return input.prReview?.comments.map((c) =>
    c.body.trim().endsWith('?')
      ? { id: c.id, reply: 'No change: the check stops a parse of an empty file.' }
      : { id: c.id, reply: `Done: ${c.body.slice(0, 60)}` },
  );
}
