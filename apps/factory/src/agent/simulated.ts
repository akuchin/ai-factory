import { type Finding, type Usage, ZERO_USAGE } from '@ai-factory/shared';
import type { Agent, AgentContext, AgentInput, AgentResult } from './types';
import { abortableSleep } from '../util';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** A small random generator with a seed, so one run gives the same values each time. */
function rng(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

type Action =
  | { kind: 'think'; text: string }
  | { kind: 'tool'; name: string; input: string; output: string; ok?: boolean }
  | { kind: 'exec'; cmd: string[]; stdout: string[]; exitCode?: number };

/**
 * An agent that does no real work. It goes through the actions of a step,
 * sends test events with delays, and returns test results.
 *
 * Markers in the issue text change its behavior. See "Simulation triggers" in docs/DECISIONS.md.
 */
export class SimulatedAgent implements Agent {
  readonly id = 'simulated';
  readonly needsRepository = false;
  readonly defaultImage = 'factory/agent:simulated';

  constructor(private readonly stepSeconds: number) {}

  async run(input: AgentInput, ctx: AgentContext): Promise<AgentResult> {
    const { emit, runner, workspace, signal } = ctx;
    const random = rng(input.runId);
    const markers = new Set((input.issue.body.match(/sim:[a-z]+/g) ?? []).map((m) => m.slice(4)));
    const usage: Usage = { ...ZERO_USAGE };

    // The copy rule: the agent sees only the files in the workspace.
    await runner.copyIn(workspace, {
      'input/issue.md': enc.encode(`# ${input.issue.title}\n\n${input.issue.body}\n`),
      ...(input.checkpoint ? { 'input/notes.md': input.checkpoint } : {}),
      ...(input.findings.length ? { 'input/findings.json': enc.encode(JSON.stringify(input.findings, null, 2)) } : {}),
    });
    const notesIn = input.checkpoint ? dec.decode(input.checkpoint) : '';
    emit('agent', {
      type: 'message',
      role: 'system',
      text: `Simulated ${input.step.role} agent. Round ${input.round}, attempt ${input.attempt}. ${
        input.checkpoint ? `Checkpoint: ${notesIn.split('\n').filter(Boolean).length} lines.` : 'No checkpoint.'
      }`,
    });

    const actions = this.script(input, markers);
    const pause = (this.stepSeconds * 1000) / (actions.length + 1);
    let callId = 0;

    for (const a of actions) {
      await abortableSleep(pause * (0.6 + random() * 0.8), signal);
      if (a.kind === 'think') {
        emit('agent', { type: 'message', role: 'assistant', text: a.text });
      } else if (a.kind === 'tool') {
        const id = `call-${++callId}`;
        emit('agent', { type: 'tool.call', callId: id, name: a.name, input: a.input });
        await abortableSleep(pause * 0.3, signal);
        emit('agent', { type: 'tool.result', callId: id, name: a.name, ok: a.ok ?? true, output: a.output });
      } else {
        const id = `call-${++callId}`;
        emit('agent', { type: 'tool.call', callId: id, name: 'Bash', input: a.cmd.join(' ') });
        const out: string[] = [];
        const { exitCode } = await runner.exec(workspace, a.cmd, {
          signal,
          simulate: { durationMs: pause, stdout: a.stdout, exitCode: a.exitCode },
          onStdout: (line) => {
            out.push(line);
            emit('runner', { type: 'log', level: 'info', text: line });
          },
        });
        emit('agent', {
          type: 'tool.result',
          callId: id,
          name: 'Bash',
          ok: exitCode === 0,
          output: `exit code ${exitCode}\n${out.slice(-3).join('\n')}`,
        });
      }
      usage.inputTokens += Math.round(2000 + random() * 6000);
      usage.outputTokens += Math.round(200 + random() * 900);
      usage.cacheReadTokens += Math.round(random() * 4000);
      usage.costUsd = round4((usage.inputTokens * 3 + usage.outputTokens * 15 + usage.cacheReadTokens * 0.3) / 1e6);
      emit('agent', { type: 'usage', usage: { ...usage } });
    }

    const failNow =
      input.step.role === 'code' && markers.has('fail') && !input.previousOutcomes.includes('failed');
    if (failNow) {
      return {
        outcome: 'failed',
        summary: 'The tests failed.',
        error: 'Simulated failure (sim:fail): 2 tests failed in ParserTest.',
        checkpoint: null,
        outputs: {},
        findings: [],
        usage,
      };
    }

    const findings = this.findings(input, markers);
    for (const f of findings) emit('agent', { type: 'finding', finding: f });

    // The agent writes its notes and results in the workspace. The factory copies them out.
    const notes = `${notesIn}${notesIn ? '\n' : ''}- ${input.step.name} (round ${input.round}): ${this.summary(input, findings)}`;
    const resultPath = input.step.role === 'spec' ? 'out/spec.md' : `out/${input.step.name}.md`;
    if ('writeFile' in runner && typeof runner.writeFile === 'function') {
      runner.writeFile(workspace, 'out/notes.md', enc.encode(notes));
      runner.writeFile(workspace, resultPath, enc.encode(`# ${input.step.name}\n\nSimulated result.\n`));
    }
    const out = await runner.copyOut(workspace, ['out/notes.md', resultPath]);
    for (const [name, content] of Object.entries(out)) emit('agent', { type: 'artifact', name, bytes: content.length });

    return {
      outcome: 'succeeded',
      summary: this.summary(input, findings),
      checkpoint: out['out/notes.md'] ?? null,
      outputs: out,
      findings,
      usage,
    };
  }

  private summary(input: AgentInput, findings: Finding[]): string {
    const blocking = findings.filter((f) => f.severity === 'blocking').length;
    switch (input.step.role) {
      case 'spec':
        return 'Wrote spec version 1 with 2 diagrams.';
      case 'code':
        return input.findings.length
          ? `Fixed ${input.findings.length} findings from round ${input.round - 1}.`
          : 'Implemented the change. 14 tests pass.';
      case 'review':
        return blocking ? `Requested changes: ${blocking} blocking findings.` : `Approved with ${findings.length} notes.`;
      case 'qa':
        return blocking ? `Found ${blocking} requirements with no test.` : 'All requirements have tests.';
    }
  }

  private findings(input: AgentInput, markers: Set<string>): Finding[] {
    const firstRound = input.round === 0;
    if (input.step.role === 'review') {
      const out: Finding[] = [
        {
          source: 'review',
          severity: 'minor',
          title: 'Rename variable `tmp` to `parsedLine`',
          file: 'src/main/kotlin/Parser.kt',
          line: 42,
        },
      ];
      if (markers.has('loop') || (markers.has('review') && firstRound)) {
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
    }
    if (input.step.role === 'qa' && markers.has('qa') && firstRound) {
      return [
        {
          source: 'qa',
          severity: 'blocking',
          title: 'No test for requirement R3 (input with only spaces)',
          detail: 'The spec lists R3. No test in ParserTest covers it.',
        },
      ];
    }
    return [];
  }

  private script(input: AgentInput, markers: Set<string>): Action[] {
    switch (input.step.role) {
      case 'spec':
        return [
          { kind: 'think', text: 'I read the issue and examine the repository structure.' },
          { kind: 'tool', name: 'Glob', input: '**/*.kt', output: '37 files' },
          { kind: 'tool', name: 'Read', input: 'src/main/kotlin/Parser.kt', output: '212 lines' },
          { kind: 'think', text: 'The change touches the parser and the CLI. I write the spec with a sequence diagram.' },
          { kind: 'tool', name: 'Write', input: 'out/spec.md', output: 'Wrote 84 lines' },
          { kind: 'think', text: 'I write the notes for the next runs.' },
        ];
      case 'code': {
        const fail = markers.has('fail') && !input.previousOutcomes.includes('failed');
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
              ? ['> Task :compileKotlin', '> Task :test', 'ParserTest > emptyInput() FAILED', 'ParserTest > spaces() FAILED', 'BUILD FAILED in 9s']
              : ['> Task :compileKotlin', '> Task :compileTestKotlin', '> Task :test', 'BUILD SUCCESSFUL in 11s'],
            exitCode: fail ? 1 : 0,
          },
          { kind: 'tool', name: 'Bash', input: 'git commit -am "Parse empty input"', output: '[factory/12 3f2a1c9] Parse empty input' },
        ];
      }
      case 'review':
        return [
          { kind: 'think', text: 'I review the diff of the branch with no context from the code agent.' },
          { kind: 'tool', name: 'Bash', input: 'git diff origin/main...HEAD --stat', output: '3 files changed, 89 insertions(+), 4 deletions(-)' },
          { kind: 'tool', name: 'Read', input: 'src/main/kotlin/Parser.kt', output: '239 lines' },
          { kind: 'think', text: 'I compare the change with the spec.' },
        ];
      case 'qa':
        return [
          { kind: 'think', text: 'I list the requirements of the spec and the issue.' },
          { kind: 'tool', name: 'Read', input: 'out/spec.md', output: 'R1..R4' },
          { kind: 'tool', name: 'Grep', input: '@Test src/test', output: '14 tests' },
          { kind: 'think', text: 'I map each requirement to the tests.' },
        ];
    }
  }
}

const round4 = (n: number) => Math.round(n * 10000) / 10000;
