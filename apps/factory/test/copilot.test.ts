import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EventBody } from '@ai-factory/shared';
import { aiCreditsFor, usageFromFile } from '../src/agent/copilot-cli';
import { CopilotStreamParser, nanoAiuToUsd } from '../src/agent/copilot-stream';

const FIXTURE = readFileSync(new URL('./fixtures/copilot-stream.jsonl', import.meta.url), 'utf8').split('\n');

function parse(lines: string[]) {
  const parser = new CopilotStreamParser();
  const events: EventBody[] = [];
  for (const line of lines) events.push(...parser.push(line));
  return { parser, events };
}

describe('CopilotStreamParser', () => {
  it('converts a real run to run events', () => {
    const { parser, events } = parse(FIXTURE);
    expect(parser.model).toBe('claude-sonnet-5.5');
    expect(parser.result).toEqual({
      isError: false,
      subtype: 'success',
      text: 'I created `b.txt` and wrote `/work/out/result.json`.',
    });

    const calls = events.filter((e) => e.type === 'tool.call');
    expect(calls.map((c) => c.name)).toEqual(['create', 'bash', 'bash', 'bash', 'create']);
    expect(calls[0]).toMatchObject({ input: '/work/repo/b.txt' });
    expect(calls[1]).toMatchObject({ input: 'cat b.txt' });

    const results = events.filter((e) => e.type === 'tool.result');
    expect(results).toHaveLength(5);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.find((r) => r.callId === calls[1]!.callId)).toMatchObject({
      name: 'bash',
      output: expect.stringContaining('world'),
    });

    expect(events.filter((e) => e.type === 'message' && e.role === 'assistant')).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'message',
      role: 'system',
      text: 'Copilot CLI 1.0.112 started. Model: claude-sonnet-5.5.',
    });
    expect(parser.usage().costUsd).toBe(0.0738);
    expect(events.at(-1)).toEqual({ type: 'usage', usage: parser.usage() });
  });

  it('reports a session error as the result', () => {
    const { parser, events } = parse([
      '{"type":"session.start","data":{"selectedModel":"sonnet","copilotVersion":"1.0.112"}}',
      '{"type":"session.error","data":{"errorType":"query","message":"Execution failed: Model \\"sonnet\\" is not available."}}',
      '{"type":"assistant.idle","data":{},"ephemeral":true}',
      '{"type":"result","exitCode":1,"usage":{"premiumRequests":0}}',
    ]);
    expect(parser.result).toEqual({
      isError: true,
      subtype: 'error',
      text: 'Execution failed: Model "sonnet" is not available.',
    });
    expect(events).toContainEqual({
      type: 'log',
      level: 'error',
      text: 'Copilot CLI: Execution failed: Model "sonnet" is not available.',
    });
  });

  it('reports a failed tool and a line that is not JSON', () => {
    const { parser, events } = parse([
      '{"type":"assistant.message","data":{"content":"","toolRequests":[{"toolCallId":"t1","name":"bash","arguments":{"command":"false"}}]}}',
      '{"type":"tool.execution_complete","data":{"toolCallId":"t1","success":false,"result":{"content":"exit code 1"}}}',
      'Error: something',
    ]);
    expect(events).toContainEqual({
      type: 'tool.result',
      callId: 't1',
      name: 'bash',
      ok: false,
      output: 'exit code 1',
      outputChars: 11,
    });
    expect(events.at(-1)).toEqual({ type: 'log', level: 'info', text: 'Error: something' });
    expect(parser.result).toBeNull();
  });
});

describe('Copilot CLI cost and usage', () => {
  it('sums the cache write of the models that give it, with no change of the input', () => {
    const usage = usageFromFile({
      modelMetrics: {
        a: { usage: { inputTokens: 100, cacheReadTokens: 40, cacheWriteTokens: 7 } },
        b: { usage: { inputTokens: 10 } },
      },
    });
    expect(usage).toMatchObject({ inputTokens: 70, cacheWriteTokens: 7 });
    expect(usageFromFile({ modelMetrics: { a: { usage: { cacheWriteTokens: 0 } } } })).toHaveProperty(
      'cacheWriteTokens',
      0,
    );
    expect(usageFromFile({ modelMetrics: { b: { usage: { inputTokens: 10 } } } })).not.toHaveProperty(
      'cacheWriteTokens',
    );
  });

  it('gives the full size of an output that it cuts', () => {
    const { events } = parse([
      JSON.stringify({
        type: 'tool.execution_complete',
        data: { toolCallId: 't1', success: true, result: { content: 'x'.repeat(5000) } },
      }),
    ]);
    expect(events[0]).toMatchObject({ type: 'tool.result', outputChars: 5000 });
  });

  it('gives the AI credit limit of a step, with the minimum of Copilot CLI', () => {
    expect(aiCreditsFor(2)).toBe(200);
    expect(aiCreditsFor(0.555)).toBe(56);
    expect(aiCreditsFor(0.1)).toBe(30);
  });

  it('converts nano AI credits to USD', () => {
    expect(nanoAiuToUsd(23_803_050_000)).toBe(0.238);
    expect(nanoAiuToUsd(0)).toBe(0);
  });

  it('reads the usage file and does not count the cache reads two times', () => {
    const usage = usageFromFile({
      totalNanoAiu: 7_380_300_000,
      modelMetrics: {
        'claude-sonnet-5.5': { usage: { inputTokens: 96400, outputTokens: 532, cacheReadTokens: 71880 } },
        'claude-haiku-5.5': { usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0 } },
      },
    });
    expect(usage).toEqual({ inputTokens: 24620, outputTokens: 542, cacheReadTokens: 71880, costUsd: 0.0738 });
  });
});
