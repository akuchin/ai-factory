import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RepositoryBootstrap } from '../src/bootstrap/bootstrap';
import { BOOTSTRAP_TEMPLATES_DIR } from '../src/bootstrap/templates';
import type { CodeHost } from '../src/code-host/code-host';
import type { RepoSettings } from '../src/config/repo-settings';
import { MemoryCodeHost } from './helpers/memory-code-host';

const REPO: RepoSettings = {
  repo: 'org/a',
  auth: { kind: 'token', tokenEnv: 'X' },
  label: 'factory',
  authors: 'trusted',
};
const AUTHOR = { name: 'Bot', email: 'bot@example.com' };
const template = (name: string) => readFileSync(new URL(name, BOOTSTRAP_TEMPLATES_DIR), 'utf8');

const setup = (write = true) => {
  const host = new MemoryCodeHost(write);
  return { host, service: new RepositoryBootstrap(host as unknown as CodeHost) };
};

describe('RepositoryBootstrap', () => {
  it('R13: opens one PR with the template files from the default branch tip', async () => {
    const { host, service } = setup();
    const result = await service.openPullRequest(REPO, AUTHOR);
    expect(result).toEqual({ kind: 'ok', created: true, pr: { number: 1, url: 'https://github.test/org/a/pull/1' } });
    const commit = [...host.commits.values()][0]!;
    expect(commit.parent).toBe(host.tip);
    expect(commit.author).toEqual(AUTHOR);
    expect(commit.message).toBe('Add .ai-factory/ for AI Factory');
    expect(commit.files).toEqual([
      { path: '.ai-factory/pipeline.yaml', content: template('pipeline.yaml'), executable: false },
      { path: '.ai-factory/check.sh', content: template('check.sh'), executable: true },
    ]);
    expect(host.branches.get('ai-factory/bootstrap')).toBe(commit.sha);
    const pr = host.prs[0]!;
    expect(pr).toMatchObject({ head: 'ai-factory/bootstrap', base: 'main', draft: false, title: commit.message });
    expect(pr.body).toContain('check.sh');
    expect(pr.body).toContain('only from the default branch');
  });

  it('R11: a second call returns the same PR and writes nothing', async () => {
    const { host, service } = setup();
    await service.openPullRequest(REPO, AUTHOR);
    const writes = host.writeCalls;
    const second = await service.openPullRequest(REPO, AUTHOR);
    expect(second).toEqual({ kind: 'ok', created: false, pr: { number: 1, url: 'https://github.test/org/a/pull/1' } });
    expect(host.writeCalls).toBe(writes);
    expect(host.prs).toHaveLength(1);
    expect(host.commits.size).toBe(1);
    expect(await service.openPullRequestOf(REPO)).toEqual({ number: 1, url: 'https://github.test/org/a/pull/1' });
  });

  it('R10: refuses when writes are off', async () => {
    const { host, service } = setup(false);
    expect(await service.openPullRequest(REPO, AUTHOR)).toEqual({ kind: 'write_off' });
    expect(host.writeCalls).toBe(0);
  });

  it('R12: refuses when the default branch has pipeline.yaml', async () => {
    const { host, service } = setup();
    host.defaultBranchFiles.set('.ai-factory/pipeline.yaml', 'version: 1\n');
    expect(await service.openPullRequest(REPO, AUTHOR)).toEqual({ kind: 'exists' });
    expect(host.writeCalls).toBe(0);
  });

  it('R15: two calls at the same time open one PR', async () => {
    const { host, service } = setup();
    const [a, b] = await Promise.all([service.openPullRequest(REPO, AUTHOR), service.openPullRequest(REPO, AUTHOR)]);
    expect([a, b].map((x) => (x.kind === 'ok' ? x.created : null)).sort()).toEqual([false, true]);
    expect(host.prs).toHaveLength(1);
    expect(host.commits.size).toBe(1);
  });

  it('R13: resets a branch that is left after a closed PR', async () => {
    const { host, service } = setup();
    await service.openPullRequest(REPO, AUTHOR);
    host.prs[0]!.open = false;
    const result = await service.openPullRequest(REPO, AUTHOR);
    expect(result).toMatchObject({ kind: 'ok', created: true, pr: { number: 2 } });
    const second = [...host.commits.values()][1]!;
    expect(second.parent).toBe(host.tip);
  });
});
