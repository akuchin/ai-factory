import {
  type EpicPlan,
  type Finding,
  planGraph,
  type ModelTier,
  type SpecQuestion,
  type TriageKind,
  type Usage,
  ZERO_USAGE,
} from '@ai-factory/shared';
import type { PrRoundSync, TriageResult } from '../domain/pr';
import {
  type Agent,
  type AgentContext,
  type AgentInput,
  type AgentResult,
  type SpecAgentInput,
  failedResult,
  withRoleFields,
} from './types';
import { abortableSleep } from '../util';
import { estimateCost } from './prices';
import { formatSimScript, parseSimScript, type SimScript, simOutcome } from './sim-script';

const SIMULATED_PRICE_MODEL = 'claude-sonnet-4';

const enc = new TextEncoder();
const dec = new TextDecoder();

function rng(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

type Action =
  | { kind: 'think'; text: string }
  | { kind: 'tool'; name: string; input: string; output: string; ok?: boolean }
  | { kind: 'exec'; cmd: string[]; stdout: string[]; exitCode?: number };

function attemptIndex(input: AgentInput): number {
  return Math.max(input.attempt - 1, input.previousOutcomes.filter((o) => o === 'failed').length);
}

export class SimulatedAgent implements Agent {
  readonly id = 'simulated';
  readonly requiredRunnerType = null;
  readonly usesRepository = false;
  readonly usesWorkspaceInputs = false;
  readonly defaultImage = 'factory/agent:simulated';

  constructor(private readonly stepSeconds: number) {}

  modelFor(tier: ModelTier): string {
    return `simulated-${tier}`;
  }

  async run(input: AgentInput, ctx: AgentContext): Promise<AgentResult> {
    const { emit, runner, workspace, signal } = ctx;
    const random = rng(input.runId);
    const usage: Usage = { ...ZERO_USAGE };
    const parsed = parseSimScript(input.issue.body);
    if (!parsed.ok) return failedResult(parsed.error, { summary: 'The sim script is not valid.', usage });
    const script = parsed.script;

    await runner.copyIn(
      workspace,
      {
        'input/issue.md': enc.encode(`# ${input.issue.title}\n\n${input.issue.body}\n`),
        ...(input.checkpoint ? { 'input/notes.md': input.checkpoint } : {}),
        ...(input.findings.length
          ? { 'input/findings.json': enc.encode(JSON.stringify(input.findings, null, 2)) }
          : {}),
      },
      { signal },
    );
    if (input.step.role === 'onboarding') return this.onboard(input, ctx, random, usage);
    const notesIn = input.checkpoint ? dec.decode(input.checkpoint) : '';
    emit('agent', {
      type: 'message',
      role: 'system',
      text: `Simulated ${input.step.role} agent. Round ${input.round}, attempt ${input.attempt}. ${
        input.checkpoint ? `Checkpoint: ${notesIn.split('\n').filter(Boolean).length} lines.` : 'No checkpoint.'
      }`,
    });

    const actions = this.script(input, script);
    const pause = (this.stepSeconds * 1000) / (actions.length + 1);
    await this.perform(actions, pause, ctx, random, usage);

    if (input.step.role === 'code' && this.blocked(input, script)) {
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
        checkpoint: enc.encode(`${notesIn}${notesIn ? '\n' : ''}- code: blocked by a conflict of R2 and R3.`),
        outputs: {},
        findings: [],
        usage,
        problem,
      };
    }

    const attempt = attemptIndex(input);
    if (input.step.role === 'code' && simOutcome(script, 'code', attempt) === 'needs_repos') {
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
    const failNow =
      (input.step.role === 'code' && simOutcome(script, 'code', attempt) === 'fail') ||
      (input.step.role === 'spec' && simOutcome(script, 'spec', attempt) === 'fail');
    if (failNow) {
      const isCode = input.step.role === 'code';
      return failedResult(
        isCode
          ? 'Simulated failure (sim:fail): 2 tests failed in ParserTest.'
          : 'Simulated failure (sim:specfail): the agent lost the connection to the model.',
        { summary: isCode ? 'The tests failed.' : 'The spec run failed.', usage },
      );
    }

    return this.succeeded(input, ctx, script, notesIn, usage);
  }

  private async onboard(
    input: AgentInput,
    ctx: AgentContext,
    random: () => number,
    usage: Usage,
  ): Promise<AgentResult> {
    const { emit, runner, workspace, signal } = ctx;
    const actions: Action[] = [
      { kind: 'think', text: 'I look for the build and test commands of the project.' },
      { kind: 'exec', cmd: ['./gradlew', 'test'], stdout: ['BUILD SUCCESSFUL in 11s'] },
    ];
    await this.perform(actions, (this.stepSeconds * 1000) / (actions.length + 1), ctx, random, usage);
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
    const bundle = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, enc.encode(text)]));
    await runner.copyIn(workspace, bundle, { signal });
    const out = await runner.copyOut(workspace, Object.keys(files), { signal });
    for (const [name, content] of Object.entries(out)) emit('agent', { type: 'artifact', name, bytes: content.length });
    return {
      outcome: 'succeeded',
      summary: 'Wrote .ai-factory/.',
      checkpoint: null,
      outputs: out,
      findings: [],
      usage,
      model: this.modelFor(input.step.model),
    };
  }

  private async perform(
    actions: Action[],
    pause: number,
    ctx: AgentContext,
    random: () => number,
    usage: Usage,
  ): Promise<void> {
    const { emit, runner, workspace, signal } = ctx;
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
        const simPath = `sim/exec/${callId}.json`;
        await runner.copyIn(
          workspace,
          {
            [simPath]: enc.encode(JSON.stringify({ stdout: a.stdout, exitCode: a.exitCode ?? 0, durationMs: pause })),
          },
          { signal },
        );
        const { exitCode } = await runner.exec(workspace, ['sim-exec', simPath], {
          signal,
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
      usage.costUsd = estimateCost(SIMULATED_PRICE_MODEL, {
        input: usage.inputTokens,
        output: usage.outputTokens,
        cacheRead: usage.cacheReadTokens,
        cacheWrite: 0,
      });
      emit('agent', { type: 'usage', usage: { ...usage } });
    }
  }

  private async succeeded(
    input: AgentInput,
    ctx: AgentContext,
    script: SimScript,
    notesIn: string,
    usage: Usage,
  ): Promise<AgentResult> {
    const { emit, runner, workspace } = ctx;
    const findings = this.findings(input, script);
    for (const f of findings) emit('agent', { type: 'finding', finding: f });

    const summary = this.summary(input, findings);
    const notes = `${notesIn}${notesIn ? '\n' : ''}- ${input.step.name} (round ${input.round}): ${summary}`;
    const triage = input.step.role === 'triage' ? simulatedTriage(input) : undefined;
    let resultPath = `out/${input.step.name}.md`;
    let resultText = `# ${input.step.name}\n\nSimulated result.\n`;
    const plan = input.step.role === 'plan' ? simulatedPlan(input as SpecAgentInput, script) : undefined;
    if (plan) {
      resultPath = 'out/plan.md';
      resultText = simulatedPlanText(input, plan);
    } else if (input.step.role === 'spec') {
      resultPath = 'out/spec.md';
      resultText = simulatedSpec(input, script);
    } else if (triage) {
      resultPath = 'out/triage.json';
      resultText = JSON.stringify(triage, null, 2);
    }
    const questions: Record<string, Uint8Array> =
      input.step.role === 'spec' || input.step.role === 'plan'
        ? { 'out/questions.json': enc.encode(JSON.stringify(simulatedQuestions(input, script), null, 2)) }
        : {};
    await runner.copyIn(
      workspace,
      {
        'out/notes.md': enc.encode(notes),
        [resultPath]: enc.encode(resultText),
        ...questions,
      },
      { signal: ctx.signal },
    );
    const out = await runner.copyOut(workspace, ['out/notes.md', resultPath, ...Object.keys(questions)], {
      signal: ctx.signal,
    });
    for (const [name, content] of Object.entries(out)) emit('agent', { type: 'artifact', name, bytes: content.length });

    return {
      outcome: 'succeeded',
      summary: this.summary(input, findings),
      checkpoint: out['out/notes.md'] ?? null,
      outputs: out,
      findings,
      usage,
      model: this.modelFor(input.step.model),
      replies: this.replies(input),
      ...(triage ? { triage } : {}),
      ...(plan ? { plan } : {}),
    };
  }

  private replies(agentInput: AgentInput): AgentResult['replies'] {
    const input = withRoleFields(agentInput);
    if (input.step.role === 'spec' || input.step.role === 'plan') {
      return (input.comments ?? []).map((c) => ({
        id: c.id,
        reply: `Changed the spec: "${c.body.slice(0, 60)}". See the section "Changes".`,
      }));
    }
    if (input.step.role === 'code' && input.prReview) {
      return input.prReview.comments.map((c) =>
        c.body.trim().endsWith('?')
          ? { id: c.id, reply: 'No change: the check stops a parse of an empty file.' }
          : { id: c.id, reply: `Done: ${c.body.slice(0, 60)}` },
      );
    }
    return undefined;
  }

  private blocked(agentInput: AgentInput, script: SimScript): boolean {
    const input = withRoleFields(agentInput);
    return (
      simOutcome(script, 'code', attemptIndex(input)) === 'blocked' &&
      (input.instruction ?? null) === null &&
      !(input.spec ?? '').includes('**R5**')
    );
  }

  private summary(agentInput: AgentInput, findings: Finding[]): string {
    const input = withRoleFields(agentInput);
    const blocking = findings.filter((f) => f.severity === 'blocking').length;
    switch (input.step.role) {
      case 'onboarding':
        return 'Wrote .ai-factory/.';
      case 'spec':
        if (input.problem) return 'Changed the spec for the problem report: added R5.';
        if (input.prReview) return 'Changed the spec for the PR review: the parser reads the file as a stream.';
        if (input.comments?.length) return `Changed the spec for ${input.comments.length} comments.`;
        return 'Wrote the first spec version with 2 diagrams.';
      case 'code':
        if (input.prReview) return `Changed the code for the PR review: ${input.prReview.comments.length} threads.`;
        return input.findings.length
          ? `Fixed ${input.findings.length} findings from round ${input.round - 1}.`
          : 'Implemented the change. 14 tests pass.';
      case 'review':
        return blocking
          ? `Requested changes: ${blocking} blocking findings.`
          : `Approved with ${findings.length} notes.`;
      case 'qa':
        return blocking ? `Found ${blocking} requirements with no test.` : 'All requirements have tests.';
      case 'plan':
        return input.comments?.length
          ? `Changed the plan for ${input.comments.length} comments.`
          : 'Split the epic into 3 stories: the schema first, then the API and the CLI at the same time.';
      case 'triage':
        return `Classified ${(input.prReview?.comments.length ?? 0) + (input.prReview?.reviews.length ?? 0)} remarks of the PR review.`;
    }
  }

  private findings(input: AgentInput, script: SimScript): Finding[] {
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
    }
    if (input.step.role === 'qa' && simOutcome(script, 'qa', input.round) === 'changes') {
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

  private script(input: AgentInput, script: SimScript): Action[] {
    switch (input.step.role) {
      case 'onboarding':
        return [];
      case 'spec':
        return [
          { kind: 'think', text: 'I read the issue and examine the repository structure.' },
          { kind: 'tool', name: 'Glob', input: '**/*.kt', output: '37 files' },
          { kind: 'tool', name: 'Read', input: 'src/main/kotlin/Parser.kt', output: '212 lines' },
          {
            kind: 'think',
            text: 'The change touches the parser and the CLI. I write the spec with a sequence diagram.',
          },
          { kind: 'tool', name: 'Write', input: 'out/spec.md', output: 'Wrote 84 lines' },
          { kind: 'think', text: 'I write the notes for the next runs.' },
        ];
      case 'code': {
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
      }
      case 'review':
        return [
          { kind: 'think', text: 'I review the diff of the branch with no context from the code agent.' },
          {
            kind: 'tool',
            name: 'Bash',
            input: 'git diff origin/main...HEAD --stat',
            output: '3 files changed, 89 insertions(+), 4 deletions(-)',
          },
          { kind: 'tool', name: 'Read', input: 'src/main/kotlin/Parser.kt', output: '239 lines' },
          { kind: 'think', text: 'I compare the change with the spec.' },
        ];
      case 'triage':
        return [
          { kind: 'think', text: 'I read the PR review and the spec.' },
          { kind: 'tool', name: 'Read', input: 'in/pr-review.json', output: 'review and threads' },
          { kind: 'think', text: 'I give each remark a kind.' },
        ];
      case 'plan':
        return [
          { kind: 'think', text: 'I read the epic and examine the modules that it touches.' },
          { kind: 'tool', name: 'Glob', input: 'src/**', output: '52 files' },
          { kind: 'think', text: 'The schema must come first. The API and the CLI do not touch the same files.' },
          { kind: 'tool', name: 'Write', input: 'out/plan.json', output: '3 stories' },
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

function simulatedPlan(input: SpecAgentInput, script: SimScript): EpicPlan {
  const { plan: _plan, ...storyScript } = script;
  const simBlock = formatSimScript(storyScript);
  const story = (key: string, title: string, dependsOn: string[], areas: string[]) => ({
    key,
    title,
    body: `${title}. Simulated story of the epic "${input.issue.title}".${simBlock ? `\n\n${simBlock}` : ''}`,
    acceptance: [`${title} works`, 'The tests pass'],
    dependsOn,
    areas,
  });
  const stories = [
    story('schema', 'Add the table for the records', [], ['src/db']),
    story('api', 'Add the API for the records', ['schema'], ['src/http']),
    story('cli', 'Add the CLI command for the records', ['schema'], ['src/cli']),
  ];
  const kind = simOutcome(script, 'plan', attemptIndex(input));
  if (input.splitCheck && kind === 'task') return { stories: stories.slice(0, 1) };
  if (kind === 'bigplan') {
    stories.push(story('docs', 'Document the records', ['api', 'cli'], ['docs']));
    stories.push(story('metrics', 'Count the records', ['api'], ['src/http/metrics']));
  }
  if (input.comments.some((c) => /split/i.test(c.body))) {
    stories.push(story('cleanup', 'Remove the old record files', ['api'], ['src/legacy']));
  }
  return { stories };
}

function simulatedPlanText(input: AgentInput, plan: EpicPlan): string {
  return `## Summary

**Problem**: ${input.issue.title}.

**Idea**: split the work into ${plan.stories.length} stories on one epic branch.

## Stories

\`\`\`mermaid
${planGraph(plan.stories)}
\`\`\`

${plan.stories.map((s) => `### ${s.key}: ${s.title}\n\n${s.body.split('\n')[0]}\n\nDepends on: ${s.dependsOn.join(', ') || 'nothing'}.`).join('\n\n')}
`;
}

function simulatedKind(text: string, sync: PrRoundSync | undefined): TriageKind {
  if (sync && /conflict/i.test(text)) return sync.result === 'conflict' ? 'code' : 'no_change';
  if (/\?\s*$|question/i.test(text)) return 'no_change';
  if (/approach/i.test(text)) return 'spec';
  if (/\btest/i.test(text)) return 'test';
  return 'code';
}

const SIMULATED_ANSWER = 'No change: the check stops a parse of an empty file.';

function simulatedTriage(agentInput: AgentInput): TriageResult {
  const input = withRoleFields(agentInput);
  const review = input.prReview ?? { reviews: [], comments: [] };
  return {
    reviews: review.reviews
      .filter((r) => r.body.trim())
      .map((r) => {
        const kind = simulatedKind(r.body, review.sync);
        return { id: r.id, kind, reason: 'Simulated triage.', reply: kind === 'no_change' ? SIMULATED_ANSWER : null };
      }),
    threads: review.comments.map((c) => {
      const kind = simulatedKind(c.body, review.sync);
      return {
        id: c.id,
        kind,
        reason: 'Simulated triage.',
        reply: kind === 'no_change' ? SIMULATED_ANSWER : null,
      };
    }),
  };
}

function simulatedQuestions(input: AgentInput, script: SimScript): SpecQuestion[] {
  const role = input.step.role === 'plan' ? 'plan' : 'spec';
  if (simOutcome(script, role, attemptIndex(input)) !== 'questions') return [];
  return [
    {
      id: 'q1',
      question: 'What does the CLI print for an empty input?',
      options: ['"No records"', 'Nothing, exit code 0', 'An error, exit code 1'],
      recommended: 0,
    },
    {
      id: 'q2',
      question: 'Is an input with only spaces also empty?',
      options: ['Yes', 'No, it is an error'],
      recommended: 0,
    },
  ];
}

function simulatedSpec(agentInput: AgentInput, script: SimScript): string {
  const input = withRoleFields(agentInput);
  const brokenDiagram = simOutcome(script, 'spec', attemptIndex(input)) === 'mermaid';
  const diagram = brokenDiagram
    ? 'sequenceDiagram\n  CLI->>Parser parse(text)'
    : 'sequenceDiagram\n  CLI->>Parser: parse(text)\n  Parser-->>CLI: list of records';
  const changes: string[] = [];
  for (const c of input.comments ?? []) changes.push(`- Comment ${c.id}: ${c.body.replace(/\s+/g, ' ').slice(0, 80)}`);
  if (input.problem) changes.push('- The problem report of the code step: added R5, changed R2.');
  if (input.prReview) changes.push('- The PR review: the parser reads the file as a stream.');
  const r5 = input.problem || (input.spec ?? '').includes('**R5**');
  return `# Spec: ${input.issue.title}

## Goal

Parse an empty input and an input with only spaces with no error.

## Current behavior

\`parse("")\` returns \`null\`. The CLI then fails with a NullPointerException.

## Required behavior

The parser returns an empty list for an empty input.

## Requirements

1. **R1** \`parse("")\` returns an empty list.
2. **R2** ${r5 ? 'The error object keeps the message text.' : 'The parser keeps the old error format.'}
3. **R3** \`parse("   ")\` returns an empty list, and the error object has the position of the first bad character.
4. **R4** The CLI prints "No records" for an empty input.
${r5 ? `5. **R5** The error object has the field \`position\`.\n` : ''}
## Design

\`\`\`mermaid
${diagram}
\`\`\`

\`\`\`mermaid
flowchart LR
  input --> trim{"blank?"}
  trim -- yes --> empty["empty list"]
  trim -- no --> parse["parse lines"]
\`\`\`

| File | Change |
|---|---|
| src/main/kotlin/Parser.kt | Check for a blank input first |
| src/main/kotlin/Cli.kt | Print "No records" |

## Tests

- ParserTest: one test for each requirement.

## Out of scope

- Other input formats.
${changes.length ? `\n## Changes\n\n${changes.join('\n')}\n` : ''}`;
}
