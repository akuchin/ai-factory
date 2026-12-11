import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EventBody } from '@ai-factory/shared';
import type { Context } from '@temporalio/activity';
import { OpenCodeAgent } from '../src/agent/opencode';
import { OpenCodeStreamParser } from '../src/agent/opencode-stream';
import type { AgentInput } from '../src/agent/types';
import type { RunEventLog } from '../src/events/log';
import { startControl } from '../src/temporal/run-control';
import { DEFAULTS } from './helpers/defaults';

const FIXTURE = readFileSync(new URL('./fixtures/opencode-stream.jsonl', import.meta.url), 'utf8').split('\n');

function parse(lines: string[]) {
  const parser = new OpenCodeStreamParser();
  const events: EventBody[] = [];
  for (const line of lines) events.push(...parser.push(line));
  return { parser, events };
}

const finish = (cost: number, reason = 'stop') =>
  JSON.stringify({
    type: 'step_finish',
    part: { reason, cost, tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 2, write: 0 } } },
  });

class Probe extends OpenCodeAgent {
  constructor(env: NodeJS.ProcessEnv) {
    super({ ...DEFAULTS.opencode, credentialEnv: ['KEY_A', 'KEY_B', 'KEY_C'] }, {} as never, () => 1, env);
  }
  cmd(model: string | null) {
    return this.command({} as AgentInput, model);
  }
  creds() {
    return this.credentials();
  }
}

describe('OpenCodeAgent', () => {
  const agent = new Probe({});

  it('gives the command with a model', () => {
    expect(agent.cmd('anthropic/claude-opus-5-5')).toEqual([
      'env',
      'OPENCODE_DISABLE_PROJECT_CONFIG=1',
      'OPENCODE_CONFIG_CONTENT={"autoupdate":false,"share":"disabled"}',
      'opencode',
      'run',
      '--format',
      'json',
      '--auto',
      '--pure',
      '--model',
      'anthropic/claude-opus-5-5',
    ]);
  });

  it('gives the command with no model', () => {
    expect(agent.cmd(null)).not.toContain('--model');
  });

  it('gives all the set variables and skips an empty one', () => {
    expect(new Probe({ KEY_A: 'a', KEY_B: '', KEY_C: 'c' }).creds()).toEqual({ KEY_A: 'a', KEY_C: 'c' });
  });

  it('throws when no variable is set', () => {
    expect(() => new Probe({ KEY_A: '' }).creds()).toThrow(
      'Set one of these environment variables for OpenCode: KEY_A, KEY_B, KEY_C.',
    );
  });
});

describe('OpenCodeStreamParser', () => {
  it('converts a real run to run events', () => {
    const { parser, events } = parse(FIXTURE);
    const calls = events.filter((e) => e.type === 'tool.call');
    const results = events.filter((e) => e.type === 'tool.result');
    expect(calls.map((c) => c.name)).toEqual(['read', 'edit']);
    expect(results.map((r) => r.name)).toEqual(['read', 'edit']);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(events.filter((e) => e.type === 'message' && e.role === 'assistant')).toHaveLength(2);
    expect(events.filter((e) => e.type === 'usage')).toHaveLength(3);
    expect(parser.usage()).toMatchObject({
      inputTokens: 6346,
      outputTokens: 141,
      cacheReadTokens: 17408,
      costUsd: 0,
    });
    expect(parser.result).toEqual({
      isError: false,
      subtype: 'stop',
      text: 'I replaced the contents of a.txt with DONE.',
    });
  });

  it('sums the cost over the model calls', () => {
    const { parser, events } = parse([finish(0.01, 'tool-calls'), finish(0.0205)]);
    expect(parser.usage()).toMatchObject({ costUsd: 0.0305, inputTokens: 20, outputTokens: 12, cacheReadTokens: 4 });
    expect(events.filter((e) => e.type === 'usage')).toHaveLength(2);
  });

  it('gives ok false for a tool with the status error', () => {
    const line = JSON.stringify({
      type: 'tool_use',
      part: { tool: 'bash', callID: 'c1', state: { status: 'error', input: { command: 'x' }, error: 'boom' } },
    });
    const { events } = parse([line]);
    expect(events[1]).toMatchObject({ type: 'tool.result', callId: 'c1', ok: false, output: 'boom' });
  });

  it('keeps an error after a later step_finish', () => {
    const error = JSON.stringify({ type: 'error', error: { name: 'APIError', data: { message: 'bad key' } } });
    const { parser, events } = parse([error, finish(0)]);
    expect(events[0]).toMatchObject({ type: 'log', level: 'error', text: 'OpenCode: bad key' });
    expect(parser.result).toEqual({ isError: true, subtype: 'error', text: 'bad key' });
  });

  it('gives a log event for a line that is not JSON, and none for an empty line', () => {
    const { events } = parse(['plain text', '']);
    expect(events).toEqual([{ type: 'log', level: 'info', text: 'plain text' }]);
  });

  it('stops the run with cost_limit when the summed cost goes above the limit', () => {
    const emitted: EventBody[] = [];
    const ctx = { cancellationSignal: new AbortController().signal, heartbeat: () => {} } as unknown as Context;
    const events = { emit: (_s: string, b: EventBody) => emitted.push(b) } as unknown as RunEventLog;
    const control = startControl(ctx, { maxSeconds: 60, maxCostUsd: 0.05 } as never, events, 'run');
    const parser = new OpenCodeStreamParser();
    for (const line of [finish(0.03, 'tool-calls'), finish(0.03)]) {
      for (const e of parser.push(line)) control.emit('agent', e);
      if (control.reason()) break;
    }
    expect(control.reason()).toBe('cost_limit');
    control.dispose();
  });
});
