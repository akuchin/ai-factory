import type { ToolLockDto } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { canRelock, currentRows, hasFloating, historyOf, shortChecksum } from '../src/tool-locks';

const row = (id: number, tool: string, request: string, version: string, replacedAt: string | null = null) =>
  ({
    id,
    tool,
    request,
    version,
    backend: tool,
    platforms: [],
    lockedBy: 'x',
    lockedAt: '2026-01-01T00:00:00.000Z',
    replacedAt,
    floating: request !== version,
  }) satisfies ToolLockDto;

const list = [
  row(1, 'java', 'zulu-21', '21.0.1', 'd'),
  row(2, 'java', 'zulu-21', '21.0.2', 'd'),
  row(3, 'java', 'zulu-21', '21.0.3'),
  row(4, 'node', '24.1.0', '24.1.0'),
  row(5, 'java', 'zulu-17', '17.0.1', 'd'),
];

describe('tool locks', () => {
  it('currentRows keeps the rows that are not replaced', () => {
    expect(currentRows(list).map((r) => r.id)).toEqual([3, 4]);
  });

  it('historyOf gives the replaced rows of the same pair, newest first', () => {
    expect(historyOf(list, list[2]!).map((r) => r.id)).toEqual([2, 1]);
    expect(historyOf(list, list[3]!)).toEqual([]);
  });

  it('canRelock needs an admin and a current floating row', () => {
    expect(canRelock(list[2]!, true)).toBe(true);
    expect(canRelock(list[2]!, false)).toBe(false);
    expect(canRelock(list[3]!, true)).toBe(false);
    expect(canRelock(list[0]!, true)).toBe(false);
  });

  it('hasFloating looks only at the current rows', () => {
    expect(hasFloating(list)).toBe(true);
    expect(hasFloating([list[3]!, list[0]!])).toBe(false);
  });

  it('shortChecksum gives the algorithm and 12 characters', () => {
    expect(shortChecksum('sha256:0123456789abcdef0123')).toBe('sha256:0123456789ab');
    expect(shortChecksum('abcdefghijklmnop')).toBe('abcdefghijkl');
    expect(shortChecksum(null)).toBe('');
  });
});
