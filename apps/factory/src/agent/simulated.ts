import { type ModelTier, type Usage, ZERO_USAGE } from '@ai-factory/shared';
import {
  type Agent,
  type AgentContext,
  type AgentInput,
  type AgentResult,
  type AgentRole,
  failedResult,
} from './types';
import { abortableSleep } from '../util';
import { estimateCost } from './prices';
import { parseSimScript } from './sim-script';
import { simulatedCodeRole } from './simulated-code';
import { simulatedOnboardingRole } from './simulated-onboarding';
import { simulatedPlanRole } from './simulated-plan';
import { simulatedQaRole } from './simulated-qa';
import { simulatedReviewRole } from './simulated-review';
import type { Action, SimulatedRole } from './simulated-role';
import { simulatedSpecRole } from './simulated-spec';
import { simulatedTriageRole } from './simulated-triage';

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

const SIMULATED_ROLES: Record<AgentRole, SimulatedRole> = {
  spec: simulatedSpecRole,
  plan: simulatedPlanRole,
  code: simulatedCodeRole,
  review: simulatedReviewRole,
  qa: simulatedQaRole,
  triage: simulatedTriageRole,
  onboarding: simulatedOnboardingRole,
};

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
    const role = SIMULATED_ROLES[input.step.role];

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
    const notesIn = input.checkpoint ? dec.decode(input.checkpoint) : '';
    if (role.keepsNotes) {
      emit('agent', {
        type: 'message',
        role: 'system',
        text: `Simulated ${input.step.role} agent. Round ${input.round}, attempt ${input.attempt}. ${
          input.checkpoint ? `Checkpoint: ${notesIn.split('\n').filter(Boolean).length} lines.` : 'No checkpoint.'
        }`,
      });
    }

    const actions = role.actions(input, script);
    const pause = (this.stepSeconds * 1000) / (actions.length + 1);
    await this.perform(actions, pause, ctx, random, usage);

    const stopped = role.stop?.({ input, script, notes: notesIn, usage, emit });
    if (stopped) return stopped;

    const findings = role.findings(input, script);
    for (const f of findings) emit('agent', { type: 'finding', finding: f });
    const summary = role.summary(input, findings);
    const { files, result } = role.outputs(input, script);
    const notes = `${notesIn}${notesIn ? '\n' : ''}- ${input.step.name} (round ${input.round}): ${summary}`;
    const written = { ...(role.keepsNotes ? { 'out/notes.md': notes } : {}), ...files };
    const bundle = Object.fromEntries(Object.entries(written).map(([name, text]) => [name, enc.encode(text)]));
    await runner.copyIn(workspace, bundle, { signal });
    const out = await runner.copyOut(workspace, Object.keys(written), { signal });
    for (const [name, content] of Object.entries(out)) emit('agent', { type: 'artifact', name, bytes: content.length });

    return {
      outcome: 'succeeded',
      summary,
      checkpoint: out['out/notes.md'] ?? null,
      outputs: out,
      findings,
      usage,
      model: this.modelFor(input.step.model),
      ...result,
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
          waitForLog: ctx.waitForLog,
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
}
