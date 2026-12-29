import { describe, expect, it } from 'vitest';
import { ClaudeStreamParser } from '../src/agent/claude-stream';
import { estimateCost } from '../src/agent/prices';
import { packTar, unpackTar } from '../src/files/tar';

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
    expect(p.usage()).toEqual({
      inputTokens: 18_000,
      outputTokens: 32_000,
      cacheReadTokens: 100_000,
      cacheWriteTokens: 5_000,
      costUsd: 0.42,
    });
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

describe('ClaudeStreamParser tokens and subagents', () => {
  const assistant = (id: string, usage: object, content: object[] = [], parent: string | null = null) =>
    JSON.stringify({ type: 'assistant', parent_tool_use_id: parent, message: { id, content, usage } });
  const toolResult = (id: string, content: string, parent: string | null = null) =>
    JSON.stringify({
      type: 'user',
      parent_tool_use_id: parent,
      message: { content: [{ type: 'tool_result', tool_use_id: id, content }] },
    });
  const final = (modelUsage?: object) =>
    JSON.stringify({ type: 'result', subtype: 'success', total_cost_usd: 0.5, modelUsage });
  const message = { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 1 };
  const model = (n: number) => ({
    inputTokens: n,
    outputTokens: 2 * n,
    cacheReadInputTokens: 3 * n,
    cacheCreationInputTokens: 4 * n,
  });
  const run = (...lines: string[]) => {
    const parser = new ClaudeStreamParser();
    const events = lines.flatMap((l) => parser.push(l));
    return { parser, events };
  };
  const fromMessages = { inputTokens: 15, outputTokens: 1, cacheReadTokens: 100, cacheWriteTokens: 5 };

  it('counts the cache write in the input during the run', () => {
    expect(run(assistant('m1', message)).parser.usage()).toMatchObject(fromMessages);
  });

  it('gives no cache write when the agent gives none', () => {
    const { parser } = run(assistant('m1', { input_tokens: 10, output_tokens: 1 }));
    expect(parser.usage()).not.toHaveProperty('cacheWriteTokens');
  });

  it('takes the final tokens from the sum of all models of the last result', () => {
    const { parser } = run(assistant('m1', message), final({ a: model(1000) }), final({ a: model(10), b: model(1) }));
    expect(parser.usage()).toEqual({
      inputTokens: 55,
      outputTokens: 22,
      cacheReadTokens: 33,
      cacheWriteTokens: 44,
      costUsd: 0.5,
    });
  });

  it.each([
    ['no modelUsage', undefined],
    ['only zeros', { a: model(0) }],
  ])('keeps the sum of the messages for a result with %s', (_name, modelUsage) => {
    const { parser } = run(assistant('m1', message), final(modelUsage));
    expect(parser.usage()).toMatchObject(fromMessages);
  });

  it('gives the parent call to the events of two parallel subagents only', () => {
    const tool = (id: string, name: string) => ({ type: 'tool_use', id, name, input: {} });
    const { events } = run(
      assistant('m1', message, [tool('a1', 'Agent'), tool('a2', 'Agent')]),
      assistant('s1', message, [tool('t1', 'Bash')], 'a1'),
      assistant('s2', message, [tool('t2', 'Read'), { type: 'text', text: 'hm' }], 'a2'),
      toolResult('t2', 'two', 'a2'),
      toolResult('t1', 'x'.repeat(5000), 'a1'),
      toolResult('a1', 'done'),
    );
    const parents = events
      .filter((e) => e.type === 'tool.call' || e.type === 'tool.result' || e.type === 'message')
      .map((e) => [e.type, 'callId' in e ? e.callId : 'text', e.parentCallId]);
    expect(parents).toEqual([
      ['tool.call', 'a1', undefined],
      ['tool.call', 'a2', undefined],
      ['tool.call', 't1', 'a1'],
      ['tool.call', 't2', 'a2'],
      ['message', 'text', 'a2'],
      ['tool.result', 't2', 'a2'],
      ['tool.result', 't1', 'a1'],
      ['tool.result', 'a1', undefined],
    ]);
    const sizes = events.flatMap((e) => (e.type === 'tool.result' ? [e.outputChars] : []));
    expect(sizes).toEqual([3, 5000, 4]);
  });
});
