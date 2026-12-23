import { eventLine, type RunEvent } from '@ai-factory/shared';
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
