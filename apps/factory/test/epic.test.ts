import { describe, expect, it } from 'vitest';
import {
  areasOverlap,
  type EpicPlan,
  planGraph,
  planProblems,
  readyStories,
  shortAreas,
  storyWait,
} from '@ai-factory/shared';
import { defaultPipeline } from './helpers/defaults';
import type { Pipeline } from '@ai-factory/shared';
import { commitsSpec } from '../src/temporal/deps';
import { parsePlan } from '../src/agent/contract';
import { epicPrBody } from '../src/temporal/epic';
import { summarySection } from '../src/temporal/story';
import { specPathFor } from '../src/pipeline/load';
import { branchOf, epicBranchFor } from '../src/domain/branches';

const story = (key: string, dependsOn: string[] = [], areas: string[] = []) => ({
  key,
  title: `Title ${key}`,
  body: '',
  acceptance: [],
  dependsOn,
  areas,
});
const plan = (...stories: ReturnType<typeof story>[]): EpicPlan => ({ stories });
const enc = new TextEncoder();

describe('commitsSpec', () => {
  const p = (commitSpec: boolean | undefined, commitStorySpecs: boolean) =>
    ({ ...(defaultPipeline('simulated') as Pipeline), commitSpec, epic: { commitStorySpecs } }) as Pipeline;

  it('CS1: gives true with no saved pipeline', () => {
    expect(commitsSpec({ kind: 'epic' }, null)).toBe(true);
  });

  it.each(['task', 'epic', 'story'] as const)('CS2: commitSpec false gives false for %s', (kind) => {
    expect(commitsSpec({ kind }, p(false, true))).toBe(false);
  });

  it.each([true, undefined])('CS3: commitSpec %s keeps the old result', (setting) => {
    expect(commitsSpec({ kind: 'task' }, p(setting, false))).toBe(true);
    expect(commitsSpec({ kind: 'epic' }, p(setting, false))).toBe(true);
    expect(commitsSpec({ kind: 'story' }, p(setting, false))).toBe(false);
    expect(commitsSpec({ kind: 'story' }, p(setting, true))).toBe(true);
  });
});

describe('plan checks', () => {
  it('EP1: a correct plan has no problems', () => {
    expect(planProblems(plan(story('a'), story('b', ['a'])), 30)).toEqual([]);
  });

  it('EP2: finds a bad key, a repeated key, an unknown dependency, and a self dependency', () => {
    const problems = planProblems(plan(story('Bad Key'), story('a'), story('a'), story('b', ['x', 'b'])), 30);
    expect(problems.join('\n')).toMatch(/"Bad Key" is not correct/);
    expect(problems.join('\n')).toMatch(/"a" is two times/);
    expect(problems.join('\n')).toMatch(/depends on "x"/);
    expect(problems.join('\n')).toMatch(/"b" depends on itself/);
  });

  it('EP2b: rejects the keys that the factory uses', () => {
    for (const key of ['sync', 'plan', 'fix-1', 'sync-12']) {
      expect(planProblems(plan(story(key)), 30)).toEqual([
        `The key "${key}" is reserved for the factory. Use another key.`,
      ]);
    }
    for (const key of ['sync-main', 'fix-login', 'planner']) {
      expect(planProblems(plan(story(key)), 30)).toEqual([]);
    }
  });

  it('EP3: finds a cycle', () => {
    expect(planProblems(plan(story('a', ['c']), story('b', ['a']), story('c', ['b'])), 30)).toEqual([
      'The dependencies have a cycle: a -> c -> b -> a.',
    ]);
  });

  it('EP4: an empty plan is not correct', () => {
    expect(planProblems(plan(), 30)).toEqual(['The plan has no stories.']);
  });
  it('uses the given story limit', () => {
    expect(planProblems(plan(story('a'), story('b')), 1)).toEqual(['The plan has more than 1 stories.']);
  });
});

describe('ready stories', () => {
  const p = plan(
    story('a', [], ['src/db']),
    story('b', ['a'], ['src/http']),
    story('c', ['a'], ['src/cli']),
    story('d', [], ['src/db/x.ts']),
  );
  const ready = (done: string[], started: string[], running: string[], max = 2) =>
    readyStories(p, { done: new Set(done), started: new Set(started), running: new Set(running), max }).map(
      (s) => s.key,
    );

  it('RS1: the first wave has only the stories with no dependencies and no common area', () => {
    expect(ready([], [], [])).toEqual(['a']);
  });

  it('RS2: after a merge the dependent stories start up to the limit', () => {
    expect(ready(['a'], ['a'], [])).toEqual(['b', 'c']);
    expect(ready(['a'], ['a'], [], 1)).toEqual(['b']);
  });

  it('RS3: a running story keeps a story with a common area waiting', () => {
    expect(ready([], ['a'], ['a'], 3)).toEqual([]);
    expect(ready(['a'], ['a', 'b', 'c'], ['b', 'c'], 3)).toEqual(['d']);
  });

  it('RS4: areas overlap by folder', () => {
    expect(areasOverlap(['src/db'], ['src/db/store.ts'])).toBe(true);
    expect(areasOverlap(['./src/db/'], ['src/db'])).toBe(true);
    expect(areasOverlap(['src/db'], ['src/dbx'])).toBe(false);
    expect(areasOverlap([], ['src'])).toBe(false);
  });
});

describe('plan file', () => {
  it('PF1: reads a correct plan.json with defaults', () => {
    const r = parsePlan(enc.encode(JSON.stringify({ stories: [{ key: 'a', title: 'A' }] })), 30);
    expect(r).toEqual({
      ok: true,
      plan: { stories: [{ key: 'a', title: 'A', body: '', acceptance: [], dependsOn: [], areas: [] }] },
    });
  });

  it('PF2: refuses a missing file, bad JSON, and a plan with a cycle', () => {
    expect(parsePlan(undefined, 30)).toEqual({ ok: false, error: 'The agent did not write out/plan.json.' });
    expect(parsePlan(enc.encode('{'), 30).ok).toBe(false);
    const cycle = parsePlan(enc.encode(JSON.stringify(plan(story('a', ['b']), story('b', ['a'])))), 30);
    expect(cycle.ok ? '' : cycle.error).toMatch(/cycle/);
  });
});

describe('plan file repos', () => {
  const withRepos = (repos: string[]) => enc.encode(JSON.stringify({ stories: [{ key: 'a', title: 'A', repos }] }));

  it('keeps correct repos and refuses an unknown name', () => {
    expect(parsePlan(withRepos(['api']), 30, ['api', 'web']).ok).toBe(true);
    const bad = parsePlan(withRepos(['db']), 30, ['api', 'web']);
    expect(bad.ok ? '' : bad.error).toMatch(
      /story "a": "db" is not a path of a "with" repository. The correct paths: api, web/,
    );
  });

  it('ignores repos when the selection is off', () => {
    expect(parsePlan(withRepos(['db']), 30, null).ok).toBe(true);
  });
});

describe('epic texts', () => {
  it('ET1: the graph has a node for each story, an edge for each dependency, and the state classes', () => {
    const g = planGraph([{ ...story('a'), state: 'merged' }, { ...story('b', ['a']), state: 'coding' }, story('c')]);
    expect(g).toContain('s_a["a: Title a"]');
    expect(g).toContain('s_a --> s_b');
    expect(g).toContain('class s_a merged');
    expect(g).toContain('class s_b running');
    expect(g).not.toContain('class s_c');
  });

  it('ET1b: the graph has a dashed arrow from a running story to a story that waits for its area', () => {
    const g = planGraph([
      { ...story('a', [], ['crates/ui/src/contrib.rs', 'crates/ui/src/tabs']), state: 'coding' },
      story('b', [], ['crates/ui/src/contrib.rs']),
      story('c', [], ['crates/ui/src/other']),
    ]);
    expect(g).toContain('s_a -.->|"contrib.rs"| s_b');
    expect(g).not.toContain('-.->|"contrib.rs"| s_c');
  });

  it('ET1c: storyWait tells the dependencies, the busy areas, or the story limit', () => {
    const a = { ...story('a', [], ['src/db']), state: 'coding' as const };
    const m = { ...story('m'), state: 'merged' as const };
    const f = { ...story('f', [], ['src/db/store.ts']), state: 'failed' as const };
    const b = story('b', ['a']);
    const c = story('c', ['m'], ['src/db/store.ts']);
    const d = story('d', ['m'], ['src/ui']);
    const all = [a, m, f, b, c, d];
    expect(storyWait(b, all)).toEqual({ kind: 'deps', keys: ['a'] });
    expect(storyWait(c, all)).toEqual({
      kind: 'areas',
      by: [
        { key: 'a', areas: ['src/db/store.ts'] },
        { key: 'f', areas: ['src/db/store.ts'] },
      ],
    });
    expect(storyWait(d, all)).toEqual({ kind: 'limit', running: 2 });
    expect(storyWait(a, all)).toBeNull();
  });

  it('ET2: the summary section ends at the next heading', () => {
    expect(summarySection('# T\n\n## Summary\n\nOne.\nTwo.\n\n## Goal\n\nX')).toBe('One.\nTwo.');
    expect(summarySection('## Summary\n\nOnly.')).toBe('Only.');
    expect(summarySection('## Goal\n\nX')).toBeNull();
  });

  it('ET3: the final PR closes the issue and lists the stories', () => {
    const body = epicPrBody({
      issue: { repo: 'o/r', tracker: 'github', issueKey: '7', issueUrl: 'u' },
      taskUrl: 'http://f/tasks/3',
      planSummary: 'The plan.',
      stories: [
        {
          key: 'a',
          title: 'A | B',
          prUrl: 'https://github.com/o/r/pull/9',
          commitUrl: null,
          taskUrl: 'http://f/tasks/4',
          skipped: false,
        },
        { key: 'b', title: 'B', prUrl: null, commitUrl: null, taskUrl: 'http://f/tasks/5', skipped: true },
        {
          key: 'c',
          title: 'C',
          prUrl: null,
          commitUrl: 'https://github.com/o/r/commit/abc',
          taskUrl: 'http://f/tasks/6',
          skipped: false,
        },
      ],
    });
    expect(body).toMatch(/^Closes #7\./);
    expect(body).toContain('| [`a`](http://f/tasks/4) | A \\| B | https://github.com/o/r/pull/9 |');
    expect(body).toContain('| [`b`](http://f/tasks/5) | B | skipped |');
    expect(body).toContain('| [`c`](http://f/tasks/6) | C | [commit](https://github.com/o/r/commit/abc) |');
  });

  it('ET4: the branches and the spec paths of an epic and a story are different', () => {
    expect(epicBranchFor({ issueKey: '7', branchPrefix: 'factory' })).toBe('factory/epic-7');
    expect(branchOf({ issueKey: '7', storyKey: 'api', branchPrefix: 'factory' })).toBe('factory/7-api');
    expect(branchOf({ issueKey: '7', storyKey: '', branchPrefix: 'factory' })).toBe('factory/7');
    expect(specPathFor('docs/specs/{issue}-{slug}.md', 7, 'Big work', 'epic')).toBe('docs/specs/7-epic-big-work.md');
  });

  it('ET5: shortAreas gives the last part of each path', () => {
    expect(shortAreas(['src/api/'])).toBe('api');
    expect(shortAreas(['src/api'])).toBe('api');
    expect(shortAreas(['/'])).toBe('/');
    expect(shortAreas(['///'])).toBe('///');
    expect(shortAreas(['a//b'])).toBe('b');
    expect(shortAreas(['a/b//'])).toBe('b');
    expect(shortAreas(['x/a', 'x/b', 'x/c'])).toBe('a, b +1');
  });

  it('ET6: shortAreas is fast on a long text with many slashes', () => {
    const slashes = '/'.repeat(100_000);
    const start = performance.now();
    expect(shortAreas([`${slashes}x${slashes}`])).toBe('x');
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('ET7: the story title escapes backslash and pipe, so a row has three columns', () => {
    const story = (key: string, title: string) => ({
      key,
      title,
      prUrl: null,
      commitUrl: null,
      taskUrl: `http://f/tasks/${key}`,
      skipped: true,
    });
    const body = epicPrBody({
      issue: { repo: 'o/r', tracker: 'github', issueKey: '7', issueUrl: 'u' },
      taskUrl: 'http://f/tasks/3',
      planSummary: 'The plan.',
      stories: [story('a', 'A | B'), story('b', 'C \\| D')],
    });
    expect(body).toContain('| A \\| B |');
    expect(body).toContain('| C \\\\\\| D |');
    const rows = body.split('\n').filter((l) => l.startsWith('| [`'));
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.match(/(?<!\\)(?:\\\\)*\|/g)).toHaveLength(4);
  });
});
