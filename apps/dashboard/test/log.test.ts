import type { RunEvent } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { appendEvent, MAX_LOG_EVENTS } from '../src/log';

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
