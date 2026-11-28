import { describe, expect, it } from 'vitest';
import { checkNeededRepos, ROLE_CONTRACTS } from '../src/agent/contract';

const enc = new TextEncoder();
const out = (repos?: string) => ({
  'out/spec.md': enc.encode('## Summary'),
  ...(repos === undefined ? {} : { 'out/repos.json': enc.encode(repos) }),
});
const read = (files: ReturnType<typeof out>, withSelection: 'all' | 'spec') =>
  ROLE_CONTRACTS.spec.read(files, { emit: () => undefined, maxStories: 30, withPaths: ['api', 'web'], withSelection });

describe('out/repos.json of the spec step', () => {
  it('gives null for no file', () => {
    expect(read(out(), 'spec')).toEqual({ ok: true, repos: null });
  });

  it('reads a correct file without duplicates', () => {
    expect(read(out('["api","web","api"]'), 'spec')).toEqual({ ok: true, repos: ['api', 'web'] });
  });

  it('refuses an unknown name and tells the correct names', () => {
    const r = read(out('["api","db"]'), 'spec');
    expect(r.ok ? '' : r.error).toBe(
      'out/repos.json is not correct: "db" is not a path of a "with" repository. The correct paths: api, web.',
    );
  });

  it('refuses a file that is not an array of strings', () => {
    expect(read(out('{"api":1}'), 'spec').ok).toBe(false);
    expect(read(out('[1]'), 'spec').ok).toBe(false);
    expect(read(out('not json'), 'spec').ok).toBe(false);
  });

  it('ignores the file with "all"', () => {
    expect(read(out('["db"]'), 'all')).toEqual({ ok: true });
  });
});

describe('checkNeededRepos', () => {
  const ask = (raw: string | undefined, o: Partial<Parameters<typeof checkNeededRepos>[1]> = {}) =>
    checkNeededRepos(raw === undefined ? undefined : enc.encode(raw), {
      role: 'code',
      withSelection: 'spec',
      withPaths: ['api', 'web', 'docs'],
      runPaths: ['api'],
      ...o,
    });
  const error = (r: ReturnType<typeof ask>) => (r.ok ? '' : r.error);

  it('gives the missing paths with no duplicates', () => {
    expect(ask('["web","docs","web","api"]')).toEqual({ ok: true, repos: ['web', 'docs'] });
  });

  it('refuses an unknown name and tells the correct paths', () => {
    expect(error(ask('["db"]'))).toContain('The correct paths: api, web, docs.');
  });

  it('refuses no file and a file that is not an array', () => {
    expect(error(ask(undefined))).toContain('did not write out/repos.json');
    expect(ask('{"a":1}').ok).toBe(false);
  });

  it('refuses a role that cannot ask and the setting "all"', () => {
    expect(error(ask('["web"]', { role: 'spec' }))).toContain('cannot ask');
    expect(error(ask('["web"]', { withSelection: 'all' }))).toContain('withSelection');
  });

  it('refuses a request of repositories that are all in the run', () => {
    expect(error(ask('["api"]'))).toContain('already in the run');
  });
});
