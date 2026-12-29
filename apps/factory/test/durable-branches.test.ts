import { afterEach, describe, expect, it } from 'vitest';
import { BRANCH_RESTORE_FAILURE } from '../src/temporal/branch-failure';
import { type ActivityEnvOptions, activityEnv, GitEditAgent, recordingGitHub } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';
import { git, memoryRecords } from './helpers/durable';
import { memoryObjects } from './helpers/memory-objects';

const BRANCH = 'factory/1';
const EPIC = 'factory/epic-1';
let env: Awaited<ReturnType<typeof activityEnv>> | undefined;
afterEach(() => env?.cleanup());

async function setup(o: { files?: Record<string, string>; write?: boolean } & ActivityEnvOptions = {}) {
  const { store: objects, objects: stored } = memoryObjects();
  const files = o.files ?? { 'a.txt': 'a\n' };
  const { github } = recordingGitHub();
  Object.assign(github, { mergePullRequest: async () => ({ merged: true }) });
  const e = await activityEnv({
    docker: true,
    agents: { 'git-edit': new GitEditAgent(files), simulated: new GitEditAgent(files) },
    pipeline: defaultPipeline('git-edit'),
    ...(o.write === false ? {} : { github }),
    withRepos: o.withRepos,
    durable: (mem) => ({
      objects,
      records: memoryRecords((repo, branch) => {
        if (repo === mem.task.repo) return mem.task.branch === branch ? mem.task.headSha : null;
        return mem.taskRepos.find((r) => r.repo === repo && r.branch === branch)?.headSha ?? null;
      }).records,
    }),
  });
  env = e;
  e.specs.push({ version: 1, content: '# Spec', mermaidErrors: [] } as never);
  const approve = async () => {
    await e.activities.commitSpec({ taskId: 1, version: 1, user: null, by: 'person' });
    e.loseDisk();
  };
  const code = async (round = 0) => {
    const result = await e.run(e.stepInput('code', { agent: 'git-edit' }, { round }));
    e.loseDisk();
    return result;
  };
  const filesOf = (origin: string, ref: string) => git(origin, 'ls-tree', '-r', '--name-only', ref).split('\n');
  return { e, files, stored, approve, code, filesOf };
}

describe('the disk is lost after each step', () => {
  it('gives a PR with the commits of the spec and of both code rounds', async () => {
    const s = await setup();
    await s.approve();
    await s.code();
    s.files['b.txt'] = 'b\n';
    await s.code(1);
    await s.e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(s.filesOf(s.e.origin, BRANCH)).toEqual(expect.arrayContaining(['a.txt', 'b.txt']));
    expect(git(s.e.origin, 'rev-list', '--count', `main..${BRANCH}`)).toBe('3');
  });

  it('pushes after a sync, also when the base branch moved after the sync', async () => {
    const s = await setup();
    await s.approve();
    await s.code();
    const who = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
    const move = (message: string) => {
      const next = git(s.e.origin, ...who, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', message);
      git(s.e.origin, 'update-ref', 'refs/heads/main', next);
      return next;
    };
    const baseSha = move('before the sync');
    move('after the sync');
    s.e.loseDisk();
    const synced = { repo: 'test/demo', baseBranch: 'main', baseSha, conflictFiles: [] };
    await s.e.activities.openPullRequest({ taskId: 1, draft: false, findings: [], repos: [synced] });
    expect(s.filesOf(s.e.origin, BRANCH)).toContain('a.txt');
  });

  it('keeps the branch in the store and gives the origin no ref with no GitHub writes', async () => {
    const s = await setup({ write: false });
    await s.approve();
    await s.code();
    await s.e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(git(s.e.origin, 'branch', '--list', BRANCH)).toBe('');
    expect([...s.stored.keys()]).toEqual([expect.stringContaining(`branches/test/demo/${BRANCH}/`)]);
  });

  it('gives a PR of a with repository', async () => {
    const s = await setup({ withRepos: ['test/extra'] });
    const extra = { repo: 'test/extra', auth: { kind: 'token' as const, tokenEnv: 'TEST_GITHUB_TOKEN' } };
    await s.e.mirror.fetch(extra);
    const headSha = await s.e.mirror.commitFile(extra, {
      branch: BRANCH,
      baseRef: 'refs/remotes/origin/main',
      path: 'extra.txt',
      content: 'extra\n',
      message: 'Change the other repository',
      author: { name: 'T', email: 't@example.com' },
    });
    s.e.taskRepos.push({ repo: extra.repo, branch: BRANCH, headSha, prNumber: null, prUrl: null });
    s.e.task.branch = null;
    s.e.loseDisk();
    await s.approve();
    await s.e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(s.filesOf(s.e.origins.get(extra.repo)!, BRANCH)).toContain('extra.txt');
  });

  it('merges a story with no PR into the epic branch when the epic has a target branch', async () => {
    const s = await setup();
    git(s.e.origin, 'branch', 'develop', 'main');
    git(s.e.origin, 'branch', EPIC, 'main');
    Object.assign(s.e.task, { kind: 'story', storyKey: '', baseBranch: EPIC, targetBranch: 'develop' });
    Object.assign(s.e.store.prs, { setPrEnd: async () => {} });
    Object.assign(s.e.store.stories, { setMergedSha: async () => {} });
    await s.approve();
    await s.code();
    expect(await s.e.activities.mergeStoryBranch({ taskId: 1 })).toMatchObject({ merged: true });
    expect(s.filesOf(s.e.origin, EPIC)).toContain('a.txt');
  });

  it('merges the PR of a story', async () => {
    const s = await setup();
    git(s.e.origin, 'branch', EPIC, 'main');
    Object.assign(s.e.task, { kind: 'story', baseBranch: EPIC });
    Object.assign(s.e.store.prs, { setPrEnd: async () => {} });
    await s.approve();
    await s.code();
    await s.e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    s.e.task.prNumber = 7;
    s.e.loseDisk();
    expect(await s.e.activities.mergeStory({ taskId: 1 })).toMatchObject({ merged: true });
  });
});

describe('a task whose bundle is missing', () => {
  it('starts no agent', async () => {
    const s = await setup();
    await s.approve();
    s.stored.clear();
    await expect(s.code()).rejects.toMatchObject({ type: BRANCH_RESTORE_FAILURE, nonRetryable: true });
    expect(s.files).toEqual({ 'a.txt': 'a\n' });
    expect(git(s.e.mirrorPath, 'branch', '--list', BRANCH)).toBe('');
  });

  it('does not mark a story as merged', async () => {
    const s = await setup();
    git(s.e.origin, 'branch', EPIC, 'main');
    Object.assign(s.e.task, { kind: 'story', baseBranch: EPIC });
    const ended: unknown[] = [];
    Object.assign(s.e.store.prs, { setPrEnd: async (_id: number, end: unknown) => void ended.push(end) });
    await s.approve();
    await s.code();
    s.stored.clear();
    await expect(s.e.activities.mergeStoryBranch({ taskId: 1 })).rejects.toMatchObject({
      type: BRANCH_RESTORE_FAILURE,
    });
    expect(ended).toEqual([]);
  });
});
