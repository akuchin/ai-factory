import { describe, expect, it } from 'vitest';
import { ClaudeStreamParser } from '../src/agent/claude-stream';
import { estimateCost } from '../src/agent/prices';
import { packTar, unpackTar } from '../src/runner/tar';

const enc = new TextEncoder();
const dec = new TextDecoder();

describe('tar', () => {
  it('packs and unpacks files', () => {
    const long = `${'a'.repeat(90)}/${'b'.repeat(60)}.txt`;
    const files = {
      'in/issue.md': enc.encode('# Issue\n'),
      'in/empty': new Uint8Array(),
      [long]: enc.encode('x'.repeat(1000)),
    };
    const out = unpackTar(packTar(files));
    expect(Object.keys(out).sort()).toEqual(Object.keys(files).sort());
    expect(dec.decode(out['in/issue.md'])).toBe('# Issue\n');
    expect(out[long]!.length).toBe(1000);
  });

  it('refuses a path with ".."', () => {
    expect(() => packTar({ '../x': new Uint8Array() })).toThrow(/\.\./);
  });
});

describe('ClaudeStreamParser', () => {
  const lines = [
    { type: 'system', subtype: 'init', model: 'claude-sonnet-5-5', session_id: 's1' },
    {
      type: 'assistant',
      message: {
        id: 'm1',
        content: [{ type: 'text', text: 'I read the issue.' }],
        usage: {
          input_tokens: 10_000,
          cache_creation_input_tokens: 5_000,
          cache_read_input_tokens: 100_000,
          output_tokens: 20_000,
        },
      },
    },
    {
      type: 'assistant',
      message: {
        id: 'm1',
        content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cargo test' } }],
        usage: {
          input_tokens: 10_000,
          cache_creation_input_tokens: 5_000,
          cache_read_input_tokens: 100_000,
          output_tokens: 25_000,
        },
      },
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'ok' }] }] },
    },
    {
      type: 'assistant',
      message: {
        id: 'm2',
        content: [{ type: 'text', text: 'Done.' }],
        usage: { input_tokens: 3_000, output_tokens: 7_000 },
      },
    },
    { type: 'result', subtype: 'success', is_error: false, result: 'All done.', total_cost_usd: 0.42, num_turns: 3 },
  ].map((l) => JSON.stringify(l));

  it('converts the stream to run events', () => {
    const p = new ClaudeStreamParser();
    const events = lines.flatMap((l) => p.push(l));
    expect(events.map((e) => e.type)).toEqual([
      'message',
      'message',
      'usage',
      'tool.call',
      'usage',
      'tool.result',
      'message',
      'usage',
      'usage',
    ]);
    expect(events.find((e) => e.type === 'tool.call')).toMatchObject({ name: 'Bash', input: 'cargo test' });
    expect(events.find((e) => e.type === 'tool.result')).toMatchObject({ name: 'Bash', ok: true, output: 'ok' });
    expect(p.model).toBe('claude-sonnet-5-5');
    expect(p.result).toMatchObject({ isError: false, costUsd: 0.42, text: 'All done.' });
    expect(p.usage()).toEqual({ inputTokens: 18_000, outputTokens: 32_000, cacheReadTokens: 100_000, costUsd: 0.42 });
    const live = events.filter((e) => e.type === 'usage');
    const costUsd = estimateCost('claude-sonnet-5-5', {
      input: 10_000,
      output: 25_000,
      cacheRead: 100_000,
      cacheWrite: 5_000,
    });
    expect(live[1]).toMatchObject({ usage: { costUsd } });
    expect(live.at(-1)).toMatchObject({ usage: { costUsd: 0.42 } });
  });

  it('keeps a line that is not JSON as a log line', () => {
    expect(new ClaudeStreamParser().push('npm warn something')).toEqual([
      { type: 'log', level: 'info', text: 'npm warn something' },
    ]);
  });
});

describe('estimateCost', () => {
  const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const cost = (kind: keyof typeof none) => estimateCost('claude-sonnet-5-5', { ...none, [kind]: 1_000_000 });

  it('counts each kind of token at its own price', () => {
    expect(cost('cacheRead')).toBeGreaterThan(0);
    expect(cost('input')).toBeGreaterThan(cost('cacheRead'));
    expect(cost('cacheWrite')).toBeGreaterThan(cost('input'));
    expect(cost('output')).toBeGreaterThan(cost('cacheWrite'));
  });

  it('gives 0 for a model with no price', () => {
    expect(estimateCost('unknown-model', { ...none, input: 1_000_000 })).toBe(0);
  });
});
