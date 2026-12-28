import type { RunDto } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { type RunItem, type RunStack, runGroups, stackText } from '../src/run-groups';
import { run } from './helpers/run';

const shape = (items: RunItem[]) => items.map((i) => (i.kind === 'run' ? i.run.id : i.runs.map((r) => r.id)));
const items = (runs: RunDto[]) => runGroups(runs).flatMap((g) => shape(g.items));
const stacks = (runs: RunDto[]) =>
  runGroups(runs)
    .flatMap((g) => g.items)
    .filter((i): i is RunStack => i.kind === 'stack');

const failed = (id: string, over: Partial<RunDto> = {}) => run(id, { state: 'failed', ...over });
const tenFailed = Array.from({ length: 10 }, (_, i) =>
  failed(`f${i}`, { error: i === 9 ? null : `error ${i}`, costUsd: 0.5 }),
);

describe('the runs of a round', () => {
  it('shows ten failed attempts and one success as one row and one stack, with the cost and the newest error', () => {
    const runs = [...tenFailed, run('ok')];
    expect(items(runs)).toEqual(['ok', tenFailed.map((r) => r.id).reverse()]);
    expect(stacks(runs)[0]).toMatchObject({ costUsd: 5, error: 'error 8' });
  });

  it('keeps the newest finished run of a step as a row, also when it failed', () => {
    expect(items([failed('a'), failed('b'), run('live', { state: 'running' })])).toEqual(['live', 'b', ['a']]);
  });

  it.each([
    { apart: 'steps', other: { step: 'qa' } },
    { apart: 'rounds', other: { round: 2 } },
    { apart: 'PR rounds', other: { prRound: 1 } },
  ])('does not mix the attempts of different $apart', ({ other }) => {
    const runs = [failed('a'), failed('b'), failed('c', other), failed('d', other)];
    expect(stacks(runs).map((s) => s.runs.map((r) => r.id))).toEqual([['c'], ['a']]);
  });

  it.each([
    { kind: 'a successful', over: { state: 'succeeded' } },
    { kind: 'a cancelled', over: { state: 'cancelled' } },
    { kind: 'a repository request', over: { state: 'failed', neededRepos: ['acme/lib'] } },
  ] as const)('keeps $kind run as a row that divides the stacks', ({ over }) => {
    const runs = [failed('a'), failed('b'), run('mid', over), failed('c'), failed('d')];
    expect(items(runs)).toEqual(['d', ['c'], 'mid', ['b', 'a']]);
  });

  it.each(['running', 'detached'] as const)('keeps a %s run out of the stacks', (state) => {
    expect(items([run('live', { state }), failed('a'), failed('b')])).toEqual(['live', 'b', ['a']]);
  });

  it('puts the stack below its row when runs of other steps are between them', () => {
    const runs = [failed('a'), run('qa', { step: 'qa' }), run('b')];
    expect(items(runs)).toEqual(['b', ['a'], 'qa']);
  });

  it('keeps the key of a stack when it gets more runs', () => {
    const before = [failed('a'), failed('b')];
    const after = [...before, failed('c'), run('d')];
    expect(stacks(after)[0]?.runs).toHaveLength(3);
    expect(stacks(after)[0]?.key).toBe(stacks(before)[0]?.key);
  });
});

describe('the text of a stack', () => {
  it.each([
    { failedRuns: 9, interrupted: 0, text: '9 failed attempts' },
    { failedRuns: 1, interrupted: 0, text: '1 failed attempt' },
    { failedRuns: 0, interrupted: 2, text: '2 interrupted attempts' },
    { failedRuns: 8, interrupted: 1, text: '8 failed, 1 interrupted attempts' },
  ])('is "$text"', ({ failedRuns, interrupted, text }) => {
    const runs = [
      ...Array.from({ length: failedRuns }, (_, i) => failed(`f${i}`)),
      ...Array.from({ length: interrupted }, (_, i) => run(`i${i}`, { state: 'interrupted' })),
    ];
    expect(stackText(runs)).toBe(text);
  });
});
