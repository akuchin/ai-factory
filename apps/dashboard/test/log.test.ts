import type { RunEvent } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { appendEvent, eventText, MAX_LOG_EVENTS } from '../src/log';
import { tokens } from '../src/format';

const ev = (seq: number) =>
  ({ seq, type: 'log', level: 'info', text: String(seq), ts: '', source: '' }) as unknown as RunEvent;

describe('appendEvent', () => {
  it('keeps the last MAX_LOG_EVENTS events and counts the dropped ones', () => {
    const list: RunEvent[] = [];
    let dropped = 0;
    for (let i = 1; i <= MAX_LOG_EVENTS + 3; i++) dropped += appendEvent(list, ev(i));
    expect(dropped).toBe(3);
    expect(list).toHaveLength(MAX_LOG_EVENTS);
    expect(list[0]!.seq).toBe(4);
    expect(list.at(-1)!.seq).toBe(MAX_LOG_EVENTS + 3);
  });

  it('ignores an event with an old sequence number', () => {
    const list = [ev(1), ev(2)];
    expect(appendEvent(list, ev(2))).toBe(0);
    expect(appendEvent(list, ev(1))).toBe(0);
    expect(list.map((e) => e.seq)).toEqual([1, 2]);
  });
});

describe('eventText', () => {
  const usage = { inputTokens: 18000, outputTokens: 1, cacheReadTokens: 0, costUsd: 0 };
  const text = (body: object) => eventText(body as RunEvent);

  it('shows the cache write only when it is known', () => {
    expect(text({ type: 'usage', usage: { ...usage, cacheWriteTokens: 5000 } })).toContain(
      `tokens in ${tokens(18000)} (cache write ${tokens(5000)}) · out`,
    );
    expect(text({ type: 'usage', usage: { ...usage, cacheWriteTokens: 0 } })).toContain('cache write');
    expect(text({ type: 'usage', usage })).not.toContain('cache write');
  });

  it('marks a line of a subagent only', () => {
    const call = { type: 'tool.call', callId: 'c', name: 'Bash', input: 'ls' };
    expect(text({ ...call, parentCallId: 'p' })).toBe(`[subagent] ${text(call)}`);
    expect(text(call)).not.toContain('[subagent]');
  });
});
