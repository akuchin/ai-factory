import { eventLine, fullEventText, MAX_FULL_LOG_CHARS, type RunEvent, selectLog } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';

const log = (text: string): RunEvent => ({ seq: 1, type: 'log', level: 'info', text }) as RunEvent;

describe('eventLine', () => {
  it('R1: keeps a text with no newline', () => {
    expect(eventLine(log('a   b  '))).toBe('[info] a   b  ');
  });

  it('R2: joins the lines with a mark', () => {
    expect(eventLine(log('a  \n\n  b'))).toBe('[info] a ⏎ b');
    expect(eventLine(log('x\r\ny'))).toBe('[info] x ⏎ y');
  });

  it('R3: cuts a long line to 500 characters', () => {
    const line = eventLine(log('y'.repeat(900))) as string;
    expect(line).toHaveLength(500);
    expect(line.endsWith('…')).toBe(true);
  });

  it('cleans a long run of spaces in linear time', () => {
    const start = Date.now();
    const line = eventLine(log(`${' '.repeat(400_000)}\n${' '.repeat(400_000)}x`));
    expect(Date.now() - start).toBeLessThan(5000);
    expect(line).toBe('[info] ⏎ x');
  });
});

const event = (body: object): RunEvent => ({ seq: 1, ...body }) as RunEvent;
const usage = { inputTokens: 18000, outputTokens: 32000, cacheReadTokens: 100000, costUsd: 1 };

describe('full log', () => {
  const call = event({ type: 'tool.call', callId: 'c', name: 'Bash', input: 'pnpm test' });
  const result = event({ type: 'tool.result', callId: 'c', name: 'Read', ok: true, output: 'one\ntwo' });

  it.each([
    [{ type: 'tool.call', name: 'Bash', input: 'pnpm test' }, 'tool Bash: pnpm test', 'tool Bash'],
    [{ type: 'tool.call', name: 'Bash', input: '' }, 'tool Bash', 'tool Bash'],
    [{ type: 'tool.call', name: 'Bash', input: '{}' }, 'tool Bash', 'tool Bash'],
    [{ type: 'tool.result', name: 'Read', ok: true, output: 'one\ntwo' }, 'result Read: one\ntwo', 'result Read: one'],
    [
      { type: 'tool.result', name: 'Bash', ok: false, output: 'no', outputChars: 312, parentCallId: 'p' },
      '[subagent] result Bash (failed) (312 chars): no',
      'result Bash (failed): no',
    ],
    [{ type: 'tool.call', name: 'Read', input: 'a.ts', parentCallId: 'p' }, '[subagent] tool Read: a.ts', 'tool Read'],
    [
      { type: 'message', role: 'assistant', text: 'a\nb', parentCallId: 'p' },
      '[subagent] assistant: a\nb',
      'assistant: a ⏎ b',
    ],
    [
      { type: 'run.finished', outcome: 'failed', error: 'boom', usage: { ...usage, cacheWriteTokens: 5000 } },
      'run finished: failed (tokens: input 18000 (with cache write 5000), cache read 100000, output 32000): boom',
      'run finished: failed: boom',
    ],
    [
      { type: 'run.finished', outcome: 'succeeded', usage },
      'run finished: succeeded (tokens: input 18000, cache read 100000, output 32000)',
      'run finished: succeeded',
    ],
  ])('gives the full and the short form of %j', (body, full, short) => {
    expect(fullEventText(event(body))).toBe(full);
    expect(eventLine(event(body))).toBe(short);
  });

  it('does not cut a long text', () => {
    expect(fullEventText(log('y'.repeat(900)))).toBe(`[info] ${'y'.repeat(900)}`);
  });

  it('finds a command and a later line of an output with grep, and counts events with tail', () => {
    const events = [call, result];
    expect(selectLog(events, { tail: 9, grep: 'PNPM', full: true }).lines).toEqual(['tool Bash: pnpm test']);
    expect(selectLog(events, { tail: 9, grep: 'two', full: true }).lines).toEqual(['result Read: one\ntwo']);
    expect(selectLog(events, { tail: 1, full: true })).toEqual({ lines: ['result Read: one\ntwo'], omitted: 0 });
    expect(selectLog(events, { tail: 9, grep: 'pnpm' })).toEqual({ lines: [] });
  });

  it('leaves out the oldest events over the limit, with the new lines in the count', () => {
    const prefix = '[info] '.length;
    const half = log('a'.repeat(MAX_FULL_LOG_CHARS / 2 - prefix));
    const rest = log('b'.repeat(MAX_FULL_LOG_CHARS / 2 - prefix - 1));
    expect(selectLog([half, rest], { tail: 9, full: true }).omitted).toBe(0);
    const over = selectLog([log('old'), half, rest], { tail: 9, full: true });
    expect(over.omitted).toBe(1);
    expect(over.lines).toHaveLength(2);
    expect(over.lines[0]).toContain('aaa');
  });

  it('keeps the newest event whole when it alone is over the limit', () => {
    const huge = log('z'.repeat(MAX_FULL_LOG_CHARS + 1));
    const selected = selectLog([call, huge], { tail: 9, full: true });
    expect(selected).toEqual({ lines: [fullEventText(huge)], omitted: 1 });
  });
});
