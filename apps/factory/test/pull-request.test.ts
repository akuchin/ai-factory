import { execFileSync } from 'node:child_process';
import { ApplicationFailure } from '@temporalio/common';
import { afterEach, describe, expect, it } from 'vitest';
import { type Finding, type Pipeline, TASK_STATE_INFO } from '@ai-factory/shared';
import { SIMULATED_SHA } from '../src/domain/simulation';
import { specPathFor } from '../src/pipeline/load';
import { activityEnv, GitEditAgent, recordingGitHub } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';

const at = (repo: string) => ({ repo, auth: { kind: 'token' as const, tokenEnv: 'X' } });
type Env = Awaited<ReturnType<typeof activityEnv>>;
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });

describe('commitSpec and openPullRequest', () => {
  let env: Env | null = null;
  afterEach(() => env?.cleanup());

  const withSpec = (e: Env, content = '# Spec') => e.specs.push({ version: 1, content, mermaidErrors: [] });
  const gitPipeline = () => defaultPipeline('git-edit');
  const gitAgents = () => ({ 'git-edit': new GitEditAgent({}) });

  it('T1: refuses a version that is not the last one', async () => {
    env = await activityEnv();
    withSpec(env);
    const err = await env.activities.commitSpec({ taskId: 1, version: 2 }).catch((e) => e);
    expect(err).toBeInstanceOf(ApplicationFailure);
    expect(err.nonRetryable).toBe(true);
    expect(err.message).toContain('is not the last version');
  });

  it('T2: records only the approval for an agent with no repository', async () => {
    env = await activityEnv();
    withSpec(env);
    const r = await env.activities.commitSpec({ taskId: 1, version: 1 });
    expect(r.sha).toBe(SIMULATED_SHA);
    expect(env.approved).toEqual([{ version: 1, path: r.path, sha: SIMULATED_SHA }]);
    expect(env.branches).toEqual([]);
    expect(env.approvers).toEqual([{ by: null, user: null }]);
  });

  it('passes the approval kind and the user to the store', async () => {
    env = await activityEnv();
    withSpec(env);
    const user = { providerId: 'kc', sub: 'u1', name: 'Anna Smith' };
    await env.activities.commitSpec({ taskId: 1, version: 1, by: 'person', user });
    expect(env.approvers).toEqual([{ by: 'person', user }]);
  });

  it('T3: commits the spec to the task branch', async () => {
    const pipeline = gitPipeline();
    env = await activityEnv({ agents: gitAgents(), pipeline });
    withSpec(env, '# Spec');
    const { path, sha } = await env.activities.commitSpec({ taskId: 1, version: 1 });
    expect(path).toBe(specPathFor(pipeline.specPath, 1, 'Test task'));
    expect(git(env.mirrorPath, 'rev-parse', 'refs/heads/factory/1').trim()).toBe(sha);
    expect(git(env.mirrorPath, 'show', `factory/1:${path}`)).toBe('# Spec\n');
    expect(git(env.mirrorPath, 'log', '-1', '--format=%B', 'factory/1')).toContain('Add the approved spec v1 for #1');
    expect(env.branches).toEqual([{ branch: 'factory/1', head: sha }]);
    expect(env.approved).toEqual([{ version: 1, path, sha }]);
  });

  describe('story specs', () => {
    const EPIC = 'factory/epic-1';
    const storyPipeline = (commitStorySpecs?: boolean) => {
      const p = gitPipeline();
      if (commitStorySpecs === undefined) return { ...p, epic: undefined };
      return { ...p, epic: { ...p.epic, commitStorySpecs } };
    };
    const storyEnv = async (commitStorySpecs?: boolean, kind: 'story' | 'task' = 'story') => {
      const e = await activityEnv({ agents: gitAgents(), pipeline: storyPipeline(commitStorySpecs) as Pipeline });
      env = e;
      const main = git(e.origin, 'rev-parse', 'main').trim();
      const tree = git(e.origin, 'rev-parse', 'main^{tree}').trim();
      const tip = git(
        e.origin,
        '-c',
        'user.name=Test',
        '-c',
        'user.email=t@example.com',
        'commit-tree',
        tree,
        '-p',
        main,
        '-m',
        'Epic plan',
      ).trim();
      git(e.origin, 'update-ref', `refs/heads/${EPIC}`, tip);
      Object.assign(e.task, { kind, baseBranch: EPIC });
      withSpec(e);
      return { e, tip };
    };
    const files = (e: Env, branch: string) => git(e.mirrorPath, 'ls-tree', '-r', '--name-only', branch);

    it('S1: a story with commitStorySpecs false makes the branch and no spec commit', async () => {
      const { e, tip } = await storyEnv(false);
      const { path, sha } = await e.activities.commitSpec({ taskId: 1, version: 1 });
      expect(sha).toBe(tip);
      expect(git(e.mirrorPath, 'rev-parse', `refs/heads/${e.task.branch}`).trim()).toBe(tip);
      expect(files(e, e.task.branch!)).not.toContain(path);
      expect(e.branches).toEqual([{ branch: e.task.branch, head: tip }]);
      expect(e.approved).toEqual([{ version: 1, path, sha: tip }]);
    });

    it('S2: a second approval gives the tip of the story branch and does not move it', async () => {
      const { e } = await storyEnv(false);
      await e.activities.commitSpec({ taskId: 1, version: 1 });
      const code = await e.mirror.commitFile(at('test/demo'), {
        branch: e.task.branch!,
        baseRef: 'refs/remotes/origin/main',
        path: 'code.txt',
        content: 'code\n',
        message: 'Code',
        author: { name: 'Test', email: 'test@example.com' },
      });
      e.specs.push({ version: 2, content: '# Spec 2', mermaidErrors: [] });
      const r = await e.activities.commitSpec({ taskId: 1, version: 2 });
      expect(r.sha).toBe(code);
      expect(git(e.mirrorPath, 'rev-parse', `refs/heads/${e.task.branch}`).trim()).toBe(code);
    });

    const withCommitSpec = async (commitSpec: boolean | undefined, kind: 'story' | 'task', stories?: boolean) => {
      const out = await storyEnv(stories, kind);
      const pipeline = { ...storyPipeline(stories), commitSpec } as Pipeline;
      out.e.extra.pipeline = pipeline;
      return out;
    };

    it.each([
      ['a usual task', 'task', undefined],
      ['a story with commitStorySpecs true', 'story', true],
    ] as const)('S4: commitSpec false makes no spec commit for %s', async (_n, kind, stories) => {
      const { e, tip } = await withCommitSpec(false, kind, stories);
      const { path, sha } = await e.activities.commitSpec({ taskId: 1, version: 1 });
      expect(sha).toBe(tip);
      expect(files(e, e.task.branch!)).not.toContain(path);
      expect(e.approved).toEqual([{ version: 1, path, sha: tip }]);
    });

    it.each([true, undefined])('S5: commitSpec %s commits the spec of a usual task', async (setting) => {
      const { e } = await withCommitSpec(setting, 'task');
      const { path } = await e.activities.commitSpec({ taskId: 1, version: 1 });
      expect(files(e, e.task.branch!)).toContain(path);
    });

    it.each([
      ['a story with commitStorySpecs true', true, 'story'],
      ['a usual task', false, 'task'],
      ['a story with a saved pipeline with no epic settings', undefined, 'story'],
    ] as const)('S3: commits the spec of %s', async (_name, setting, kind) => {
      const { e } = await storyEnv(setting, kind);
      const { path, sha } = await e.activities.commitSpec({ taskId: 1, version: 1 });
      expect(git(e.mirrorPath, 'show', `${e.task.branch}:${path}`)).toBe('# Spec\n');
      expect(git(e.mirrorPath, 'rev-parse', `refs/heads/${e.task.branch}`).trim()).toBe(sha);
    });
  });

  const withBranch = async (opts: Parameters<typeof activityEnv>[0]) => {
    env = await activityEnv({ agents: gitAgents(), pipeline: gitPipeline(), ...opts });
    withSpec(env);
    await env.activities.commitSpec({ taskId: 1, version: 1 });
    return env;
  };

  it('T4: simulates the PR when GitHub writes are off', async () => {
    const { github, calls } = recordingGitHub();
    const e = await withBranch({ github: { ...github, write: false } });
    const r = await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(r.note).toContain('Simulated PR (GitHub writes are off)');
    expect(calls.upsertPullRequest).toEqual([]);
  });

  it('T5: simulates the PR when the task has no branch', async () => {
    const { github, calls } = recordingGitHub();
    env = await activityEnv({ github });
    const r = await env.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(r.note).toContain('no task branch');
    expect(calls.upsertPullRequest).toEqual([]);
    expect(git(env.origin, 'branch', '--list', 'factory/1').trim()).toBe('');
  });

  it('links the committed spec with the address of the code host', async () => {
    const { github, calls } = recordingGitHub();
    const e = await withBranch({ github });
    const approvedSpec = { version: 1, path: 'specs/1.md', by: 'person', userName: null };
    Object.assign(e.store.tasks, {
      getTaskExtra: async () => ({ specChanges: 0, withRepos: null, pipeline: gitPipeline(), approvedSpec }),
    });
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(calls.upsertPullRequest[0]!.body).toContain('(https://code.test/test/demo/blob/factory/1/specs/1.md)');
  });

  it('T6: pushes the branch, opens the PR, and publishes the status', async () => {
    const { github, calls } = recordingGitHub();
    const e = await withBranch({ github });
    const r = await e.activities.openPullRequest({ taskId: 1, draft: true, findings: [] });
    expect(git(e.origin, 'rev-parse', 'refs/heads/factory/1').trim()).toBe(e.branches[0]!.head);
    expect(calls.upsertPullRequest).toHaveLength(1);
    expect(calls.upsertPullRequest[0]).toMatchObject({ head: 'factory/1', base: 'main', draft: true });
    expect(calls.upsertPullRequest[0]!.body).toContain('Add the approved spec v1 for #1');
    expect(e.prs).toEqual([{ number: 7, url: 'https://github.com/test/demo/pull/7', prRepo: null }]);
    expect(calls.setStatusLabel[0]![2]).toBe(TASK_STATE_INFO.pr_ready.label);
    expect(calls.comment).toHaveLength(1);
    expect(calls.comment[0]![2]).toContain('https://github.com/test/demo/pull/7');
    expect(r.note).toMatch(/^Draft PR test\/demo#7\./);
  });

  it('T7: sets the label and writes no comment when the PR exists', async () => {
    const { github, calls } = recordingGitHub({ created: false });
    const e = await withBranch({ github });
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(calls.setStatusLabel).toHaveLength(1);
    expect(calls.comment).toEqual([]);
  });

  it.each([
    { method: 'setStatusLabel', labels: [] },
    { method: 'comment', labels: [TASK_STATE_INFO.pr_ready.label] },
  ])('an error of $method in the announcement does not stop the activity', async ({ method, labels }) => {
    const { github } = recordingGitHub();
    const fail = async () => {
      throw new Error(`${method} failed`);
    };
    const e = await withBranch({ github: { ...github, [method]: fail } });
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(e.prs).toHaveLength(1);
    expect(e.statusLabels).toEqual(labels);
  });

  it('T9: a draft PR note counts the findings', async () => {
    const { github } = recordingGitHub();
    const e = await withBranch({ github });
    const findings: Finding[] = [
      { source: 'review', severity: 'blocking', title: 'A bug' },
      { source: 'review', severity: 'minor', title: 'A style note' },
    ];
    const r = await e.activities.openPullRequest({ taskId: 1, draft: true, findings });
    expect(r.note).toBe('Draft PR test/demo#7. Open findings: 1. Review notes: 1.');
    const done = await e.activities.openPullRequest({ taskId: 1, draft: false, findings });
    expect(done.note).toBe('PR test/demo#8. Open findings: 0. Review notes: 1.');
  });

  it('T10: the simulated note of a draft has the open findings count', async () => {
    env = await activityEnv();
    const findings: Finding[] = [
      { source: 'review', severity: 'blocking', title: 'A bug' },
      { source: 'review', severity: 'minor', title: 'A style note' },
    ];
    const r = await env.activities.openPullRequest({ taskId: 1, draft: true, findings });
    expect(r.note).toMatch(/Open findings: 1\b.*Review notes: 1\b/);
  });

  it('T11: the comment for one new PR names the PR and the task page', async () => {
    const { github, calls } = recordingGitHub();
    const e = await withBranch({ github });
    await e.activities.openPullRequest({ taskId: 1, draft: true, findings: [] });
    expect(calls.comment[0]![2]).toContain('draft PR');
    expect(calls.comment[0]![2]).toContain('https://github.com/test/demo/pull/7');
    expect(calls.comment[0]![2]).toContain('http://localhost:8080/tasks/1');
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(calls.comment[1]![2]).not.toContain('draft');
  });

  it('T13: commitSpec with no spec version fails with version 0', async () => {
    env = await activityEnv();
    const err = await env.activities.commitSpec({ taskId: 1, version: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(ApplicationFailure);
    expect(err.nonRetryable).toBe(true);
    expect(err.message).toContain('is not the last version (v0)');
  });
});

describe('PRs in more than one repository', () => {
  let env: Env | null = null;
  afterEach(() => env?.cleanup());
  const MAIN = 'test/demo';
  const BASE = 'refs/remotes/origin/main';
  const author = { name: 'Test', email: 'test@example.com' };
  const settings = (repo: string) => ({
    repo,
    auth: { kind: 'token' as const, tokenEnv: 'TEST_GITHUB_TOKEN' },
    label: 'factory',
  });

  const withBranch = async (e: Env, repo: string, changed: boolean) => {
    await e.mirror.fetch(settings(repo));
    const head = changed
      ? await e.mirror.commitFile(at(repo), {
          branch: 'factory/1',
          baseRef: BASE,
          path: 'extra.txt',
          content: 'extra\n',
          message: 'Change the extra repository',
          author,
        })
      : git(e.mirrorPathOf(repo), 'rev-parse', BASE).trim();
    if (!changed) git(e.mirrorPathOf(repo), 'branch', 'factory/1', BASE);
    e.taskRepos.push({ repo, branch: 'factory/1', headSha: head, prNumber: null, prUrl: null });
  };

  const mainBranch = async (e: Env) => {
    e.specs.push({ version: 1, content: '# Spec', mermaidErrors: [] });
    await e.activities.commitSpec({ taskId: 1, version: 1 });
  };

  const open = (e: Env, draft = false) => e.activities.openPullRequest({ taskId: 1, draft, findings: [] });
  const options = (withRepos: string[], github: ReturnType<typeof recordingGitHub>['github']) => ({
    agents: { 'git-edit': new GitEditAgent({}) },
    pipeline: defaultPipeline('git-edit'),
    withRepos,
    github,
  });

  it('R1: opens the PR of the with repository first and links it from the main PR', async () => {
    const { github, calls } = recordingGitHub();
    env = await activityEnv(options(['test/extra'], github));
    await mainBranch(env);
    await withBranch(env, 'test/extra', true);
    const r = await open(env);
    expect(calls.upsertPullRequest.map((p) => p.repo)).toEqual(['test/extra', MAIN]);
    expect(calls.upsertPullRequest[0]!.body).toContain('Part of test/demo#1.');
    expect(calls.upsertPullRequest[1]!.body).toContain('## Related pull requests');
    expect(calls.upsertPullRequest[1]!.body).toContain('test/extra#7: https://github.com/test/extra/pull/7');
    expect(env.repoPrs).toEqual([{ repo: 'test/extra', number: 7, url: 'https://github.com/test/extra/pull/7' }]);
    expect(env.prs).toEqual([{ number: 8, url: 'https://github.com/test/demo/pull/8', prRepo: null }]);
    expect(r.note).toMatch(/^PR test\/demo#8, test\/extra#7\./);
    expect(git(env.origins.get('test/extra')!, 'rev-parse', 'refs/heads/factory/1').trim()).toBe(
      env.taskRepos[0]!.headSha,
    );
  });

  it('R2: pushes nothing and opens no PR for a with repository with no new commits', async () => {
    const { github, calls } = recordingGitHub();
    env = await activityEnv(options(['test/idle'], github));
    await mainBranch(env);
    await withBranch(env, 'test/idle', false);
    await open(env);
    expect(calls.upsertPullRequest.map((p) => p.repo)).toEqual([MAIN]);
    expect(git(env.origins.get('test/idle')!, 'branch', '--list', 'factory/1').trim()).toBe('');
    expect(env.repoPrs).toEqual([]);
    expect(calls.upsertPullRequest[0]!.body).not.toContain('Related pull requests');
  });

  it('R3: says that there is no PR when no task branch has new commits', async () => {
    const { github, calls } = recordingGitHub();
    env = await activityEnv(options(['test/idle'], github));
    await withBranch(env, 'test/idle', false);
    const r = await open(env);
    expect(r.note).toBe('No PR: the task branches have no new commits.');
    expect(calls.upsertPullRequest).toEqual([]);
    expect(env.prs).toEqual([]);
    expect(calls.setStatusLabel.map((a) => a[2])).toEqual([TASK_STATE_INFO.pr_ready.label]);
  });

  it('R4: one comment lists the URL of each new PR', async () => {
    const { github, calls } = recordingGitHub();
    env = await activityEnv(options(['test/extra'], github));
    await mainBranch(env);
    await withBranch(env, 'test/extra', true);
    await open(env);
    expect(calls.comment).toHaveLength(1);
    const body = calls.comment[0]![2] as string;
    expect(body).toContain('in each changed repository');
    expect(body).toContain('- test/demo: https://github.com/test/demo/pull/8');
    expect(body).toContain('- test/extra: https://github.com/test/extra/pull/7');
  });
});

describe('a lead PR in a with repository', () => {
  let env: Env | null = null;
  afterEach(() => env?.cleanup());
  const MAIN = 'test/demo';
  const BASE = 'refs/remotes/origin/main';
  const author = { name: 'Test', email: 'test@example.com' };
  const settings = (repo: string) => ({
    repo,
    auth: { kind: 'token' as const, tokenEnv: 'TEST_GITHUB_TOKEN' },
    label: 'factory',
  });

  const changed = async (e: Env, repo: string) => {
    await e.mirror.fetch(settings(repo));
    const head = await e.mirror.commitFile(at(repo), {
      branch: 'factory/1',
      baseRef: BASE,
      path: 'extra.txt',
      content: 'extra\n',
      message: `Change ${repo}`,
      author,
    });
    e.taskRepos.push({ repo, branch: 'factory/1', headSha: head, prNumber: null, prUrl: null });
  };

  const emptyMainBranch = async (e: Env) => {
    await e.mirror.fetch(settings(MAIN));
    git(e.mirrorPath, 'branch', 'factory/1', BASE);
    e.task.branch = 'factory/1';
  };

  const setup = async (withRepos: string[], o: { created?: boolean } = {}) => {
    const { github, calls } = recordingGitHub(o);
    env = await activityEnv({
      agents: { 'git-edit': new GitEditAgent({}) },
      pipeline: defaultPipeline('git-edit'),
      withRepos,
      github,
    });
    await emptyMainBranch(env);
    return { e: env, calls };
  };

  it('R1, R3: opens no main PR, makes the with PR the lead PR, and goes to pr_ready', async () => {
    const { e, calls } = await setup(['test/extra']);
    await changed(e, 'test/extra');
    const r = await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(calls.upsertPullRequest.map((p) => p.repo)).toEqual(['test/extra']);
    expect(git(e.origin, 'branch', '--list', 'factory/1').trim()).toBe('');
    expect(e.prs).toEqual([{ number: 7, url: 'https://github.com/test/extra/pull/7', prRepo: 'test/extra' }]);
    expect(r.note).toMatch(/^PR test\/extra#7\./);
    expect(calls.setStatusLabel.map((a) => a[2])).toEqual([TASK_STATE_INFO.pr_ready.label]);
  });

  it('R4, R5: the lead body closes the issue and the other with PR is opened first', async () => {
    const { e, calls } = await setup(['test/extra', 'test/more']);
    await changed(e, 'test/extra');
    await changed(e, 'test/more');
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(calls.upsertPullRequest.map((p) => p.repo)).toEqual(['test/more', 'test/extra']);
    const [other, lead] = calls.upsertPullRequest;
    expect(other!.body).toContain('Part of test/demo#1.');
    expect(other!.body).not.toContain('closes the issue');
    expect(lead!.body).toContain('Closes test/demo#1.');
    expect(lead!.body).not.toContain('Part of');
    expect(lead!.body).toContain('test/more#7: https://github.com/test/more/pull/7');
    expect(e.prs.at(-1)).toMatchObject({ number: 8, prRepo: 'test/extra' });
  });

  it('R2: a main PR with commits stays the lead PR', async () => {
    const { e, calls } = await setup(['test/extra']);
    await changed(e, 'test/extra');
    git(e.mirrorPath, 'update-ref', '-d', 'refs/heads/factory/1');
    e.specs.push({ version: 1, content: '# Spec', mermaidErrors: [] });
    await e.activities.commitSpec({ taskId: 1, version: 1 });
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(calls.upsertPullRequest.map((p) => p.repo)).toEqual(['test/extra', MAIN]);
    expect(calls.upsertPullRequest[0]!.body).toContain('The PR of the main repository closes the issue.');
    expect(e.prs.at(-1)).toMatchObject({ prRepo: null });
  });

  it('R10, R11: a PR round answers in the lead PR repository', async () => {
    const { e, calls } = await setup(['test/extra'], { created: false });
    await changed(e, 'test/extra');
    e.task.prNumber = 7;
    e.task.prRepo = 'test/extra';
    e.prReviews.push({
      id: 50,
      prRound: 1,
      author: 'alice',
      body: 'Please fix',
      url: null,
      submittedAt: null,
      kind: null,
      kindReason: null,
      reply: null,
      comments: [
        {
          id: 101,
          path: 'a.ts',
          line: 1,
          author: 'alice',
          body: 'x',
          earlier: false,
          reply: 'Done.',
          repliedAt: null,
          kind: null,
          kindReason: null,
        },
      ],
    });
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [], prRound: 1 });
    const repoOfCall = (c: unknown[]) => (c[0] as { repo: string }).repo;
    expect(calls.pullRequestEnd.map((c) => [repoOfCall(c), c[1]])).toEqual([['test/extra', 7]]);
    expect(calls.replyToReviewComment.map((c) => [repoOfCall(c), c[1], c[2]])).toEqual([['test/extra', 7, 101]]);
    expect(calls.comment.map((c) => [repoOfCall(c), c[1]])).toEqual([['test/extra', 7]]);
    expect(calls.requestReviewers.map((c) => [repoOfCall(c), c[1]])).toEqual([['test/extra', 7]]);
  });

  it('a PR round answers the review of a with PR in that PR and keeps the round comment on the lead PR', async () => {
    const { e, calls } = await setup(['test/extra'], { created: false });
    await changed(e, 'test/extra');
    e.specs.push({ version: 1, content: '# Spec', mermaidErrors: [] });
    await e.activities.commitSpec({ taskId: 1, version: 1 });
    const target = { prRepo: 'test/extra', prNumber: 41 };
    e.prReviews.push({
      id: 50,
      prRound: 1,
      author: 'alice',
      body: 'Please fix',
      url: null,
      submittedAt: null,
      kind: null,
      kindReason: null,
      reply: null,
      ...target,
      comments: [
        {
          id: 101,
          path: 'extra/a.ts',
          line: 1,
          author: 'alice',
          body: 'x',
          earlier: false,
          reply: 'Done.',
          repliedAt: null,
          kind: null,
          kindReason: null,
          ...target,
        },
      ],
    });
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [], prRound: 1 });
    const repoOfCall = (c: unknown[]) => (c[0] as { repo: string }).repo;
    const lead = e.prs.at(-1);
    expect(lead).toMatchObject({ prRepo: null });
    expect(calls.replyToReviewComment.map((c) => [repoOfCall(c), c[1], c[2]])).toEqual([['test/extra', 41, 101]]);
    expect(calls.comment.map((c) => [repoOfCall(c), c[1]])).toEqual([
      [MAIN, lead?.number],
      ['test/extra', 41],
    ]);
    expect(calls.requestReviewers.map((c) => [repoOfCall(c), c[1], c[2]])).toEqual([['test/extra', 41, ['alice']]]);
  });

  describe('mergeStory', () => {
    const EPIC = 'factory/epic-1';
    type Merge = { merged: true; sha: string } | { merged: false; reason: string };
    const storySetup = async (answer: Merge = { merged: true, sha: 'merge-sha' }) => {
      const { github, calls } = recordingGitHub();
      const merges: { repo: string; number: number; method: string }[] = [];
      const deleted: string[][] = [];
      Object.assign(github, {
        mergePullRequest: async (r: { repo: string }, number: number, o: { method: string }) => {
          merges.push({ repo: r.repo, number, method: o.method });
          return answer;
        },
        deleteBranch: async (r: { repo: string }, branch: string) => void deleted.push([r.repo, branch]),
      });
      const e = await activityEnv({
        agents: { 'git-edit': new GitEditAgent({}) },
        pipeline: defaultPipeline('git-edit'),
        withRepos: [`test/extra@${EPIC}`],
        github,
      });
      env = e;
      await emptyMainBranch(e);
      await changed(e, 'test/extra');
      Object.assign(e.taskRepos[0]!, { prNumber: 7 });
      Object.assign(e.task, { kind: 'story', baseBranch: EPIC, prNumber: 7, prRepo: 'test/extra' });
      const ended: unknown[] = [];
      Object.assign(e.store.prs, { setPrEnd: async (_id: number, end: unknown) => void ended.push(end) });
      return { e, calls, merges, deleted, ended };
    };

    it('merges a lead PR of a with repository one time, deletes its branch, and leaves the main repository', async () => {
      const { e, calls, merges, deleted, ended } = await storySetup();
      expect(await e.activities.mergeStory({ taskId: 1 })).toMatchObject({ merged: true });
      expect(merges).toEqual([{ repo: 'test/extra', number: 7, method: 'squash' }]);
      expect(deleted).toEqual([['test/extra', 'factory/1']]);
      expect(ended).toEqual([{ mergedAt: expect.any(Date), closedAt: null }]);
      expect(calls.pullRequestEnd.map((c) => (c[0] as { repo: string }).repo)).toEqual(['test/extra']);
    });

    it('gives the reason of GitHub and keeps the branch when GitHub refuses the merge', async () => {
      const { e, deleted, ended } = await storySetup({ merged: false, reason: 'not mergeable' });
      expect(await e.activities.mergeStory({ taskId: 1 })).toEqual({
        merged: false,
        conflict: expect.stringContaining('not mergeable'),
      });
      expect(deleted).toEqual([]);
      expect(ended).toEqual([]);
    });

    it('merges nothing when the epic branch moved after the sync of the story', async () => {
      const { e, merges } = await storySetup();
      const origin = e.origins.get('test/extra')!;
      const who = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
      const moved = git(origin, ...who, 'commit-tree', `${EPIC}^{tree}`, '-p', EPIC, '-m', 'Other story').trim();
      git(origin, 'update-ref', `refs/heads/${EPIC}`, moved);
      expect(await e.activities.mergeStory({ taskId: 1 })).toEqual({ merged: false, moved: true });
      expect(merges).toEqual([]);
    });
  });

  it('R12: the conflict round does not comment on the main repository', async () => {
    const { e, calls } = await setup(['test/extra']);
    e.task.prNumber = 7;
    e.task.prRepo = 'test/extra';
    await e.activities.finishConflictRound({
      taskId: 1,
      repos: [{ repo: MAIN, baseBranch: 'main', baseSha: 'abcdef1234567890', conflictFiles: [] }],
    });
    expect(calls.comment).toEqual([]);
  });
});

describe('openPullRequest after a push of a person and in a PR round', () => {
  let env: Env | null = null;
  afterEach(() => env?.cleanup());

  const ready = async (github: ReturnType<typeof recordingGitHub>['github']) => {
    env = await activityEnv({
      agents: { 'git-edit': new GitEditAgent({}) },
      pipeline: defaultPipeline('git-edit'),
      github,
    });
    env.specs.push({ version: 1, content: '# Spec', mermaidErrors: [] });
    await env.activities.commitSpec({ taskId: 1, version: 1 });
    return env;
  };

  const foreignPush = (e: Env): string => {
    const clone = `${e.origin}-clone`;
    execFileSync('git', ['clone', '-q', '-b', 'factory/1', e.origin, clone]);
    execFileSync('git', [
      '-C',
      clone,
      '-c',
      'user.name=P',
      '-c',
      'user.email=p@example.com',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'Fix of a person',
    ]);
    execFileSync('git', ['-C', clone, 'push', '-q', 'origin', 'factory/1']);
    return git(clone, 'rev-parse', 'HEAD').trim();
  };

  it('P1: refuses to overwrite a commit of a person and overwrites after the decision', async () => {
    const { github, calls } = recordingGitHub();
    const e = await ready(github);
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    const person = foreignPush(e);

    const refused = await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(refused.conflict).toContain('commits that the factory did not push');
    expect(git(e.origin, 'rev-parse', 'refs/heads/factory/1').trim()).toBe(person);
    expect(calls.upsertPullRequest).toHaveLength(1);

    const forced = await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [], overwrite: true });
    expect(forced.conflict).toBeUndefined();
    expect(git(e.origin, 'rev-parse', 'refs/heads/factory/1').trim()).toBe(e.branches[0]!.head);
  });

  const updateBranch = (e: Env): string => {
    const clone = `${e.origin}-update`;
    const who = ['-c', 'user.name=P', '-c', 'user.email=p@example.com'];
    execFileSync('git', ['clone', '-q', e.origin, clone]);
    execFileSync('git', ['-C', clone, ...who, 'commit', '-q', '--allow-empty', '-m', 'Base moves']);
    execFileSync('git', ['-C', clone, 'push', '-q', 'origin', 'HEAD:main']);
    execFileSync('git', ['-C', clone, 'checkout', '-q', 'factory/1']);
    execFileSync('git', ['-C', clone, ...who, 'merge', '-q', '--no-ff', '-m', 'Merge branch main', 'origin/main']);
    execFileSync('git', ['-C', clone, 'push', '-q', 'origin', 'factory/1']);
    return git(clone, 'rev-parse', 'HEAD').trim();
  };

  it('R10: takes "Update branch" of a person: no conflict, and the push keeps the merge', async () => {
    const { github, calls } = recordingGitHub();
    const e = await ready(github);
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    const merge = updateBranch(e);

    const r = await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(r.conflict).toBeUndefined();
    expect(calls.upsertPullRequest).toHaveLength(2);
    expect(git(e.origin, 'rev-parse', 'refs/heads/factory/1').trim()).toBe(merge);
  });

  it('gives the commit prefix of the task to the merge of a remote branch that moved before the push', async () => {
    const e = await ready(recordingGitHub().github);
    e.task.commitMessage = { pattern: '^(TECH)', prefix: 'TECH' };
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    const pushed = git(e.mirrorPath, 'rev-parse', 'factory/1').trim();
    const local = git(
      e.mirrorPath,
      '-c',
      'user.name=A',
      '-c',
      'user.email=a@example.com',
      'commit-tree',
      'factory/1^{tree}',
      '-p',
      pushed,
      '-m',
      'TECH Work of the agent',
    ).trim();
    git(e.mirrorPath, 'update-ref', 'refs/heads/factory/1', local);
    const merge = updateBranch(e);

    const r = await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(r.conflict).toBeUndefined();
    expect(git(e.origin, 'log', '-1', '--format=%P', 'factory/1').trim()).toBe(`${local} ${merge}`);
    expect(git(e.origin, 'log', '-1', '--format=%s', 'factory/1').trim()).toBe('TECH Merge factory/1 into factory/1');
  });

  it('P2: pushes again with no check when the remote branch is at the last push', async () => {
    const { github, calls } = recordingGitHub();
    const e = await ready(github);
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    const r = await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(r.conflict).toBeUndefined();
    expect(calls.upsertPullRequest).toHaveLength(2);
    expect(e.pushed.get('')).toBe(e.branches[0]!.head);
  });

  it('P3: answers each thread one time, comments on the PR, and requests the review again', async () => {
    const { github, calls } = recordingGitHub({ created: false });
    const e = await ready(github);
    const comment = (id: number, reply: string | null) => ({
      id,
      path: 'a.ts',
      line: 1,
      author: 'alice',
      body: 'x',
      earlier: false,
      reply,
      repliedAt: null,
      kind: null,
      kindReason: null,
    });
    e.prReviews.push({
      id: 50,
      prRound: 1,
      author: 'alice',
      body: 'Please fix',
      url: 'https://github.com/test/demo/pull/7#pullrequestreview-50',
      submittedAt: null,
      kind: null,
      kindReason: null,
      reply: null,
      comments: [comment(101, 'Renamed it.'), comment(102, null)],
    });
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [], prRound: 1 });
    expect(calls.replyToReviewComment.map((c) => [c[1], c[2], c[3]])).toEqual([
      [7, 101, 'AI Factory: Renamed it.'],
      [7, 102, expect.stringContaining('gave no reply')],
    ]);
    const prComment = calls.comment.find((c) => c[1] === 7);
    expect(prComment?.[2]).toContain('PR round 1 is done');
    expect(prComment?.[2]).toContain('@alice');
    expect(calls.requestReviewers).toEqual([[expect.anything(), 7, ['alice']]]);

    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [], prRound: 1 });
    expect(calls.replyToReviewComment).toHaveLength(2);
  });
});

describe('settings of a task', () => {
  let env: Env | null = null;
  afterEach(() => env?.cleanup());

  const withBranch = async (opts: Parameters<typeof activityEnv>[0]) => {
    env = await activityEnv({
      agents: { 'git-edit': new GitEditAgent({}) },
      pipeline: defaultPipeline('git-edit'),
      ...opts,
    });
    env.specs.push({ version: 1, content: '# Spec', mermaidErrors: [] });
    return env;
  };
  const author = (e: Env) => git(e.mirrorPath, 'log', '-1', '--format=%an <%ae>', 'factory/1').trim();

  it('R8: a task that started with github.write: true still writes after the current value is false', async () => {
    const { github, calls } = recordingGitHub();
    const e = await withBranch({ github: { ...github, write: false } });
    e.task.githubWrite = true;
    e.task.branch = 'factory/1';
    await e.activities.commitSpec({ taskId: 1, version: 1 });
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(calls.upsertPullRequest).toHaveLength(1);
    expect(calls.setStatusLabel).toHaveLength(1);
  });

  it('R8: a task that started with github.write: false sends no write after the current value is true', async () => {
    const { github, calls } = recordingGitHub();
    const e = await withBranch({ github });
    e.task.githubWrite = false;
    await e.activities.commitSpec({ taskId: 1, version: 1 });
    const r = await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(r.note).toContain('GitHub writes are off');
    expect(calls.upsertPullRequest).toEqual([]);
    expect(calls.setStatusLabel).toEqual([]);
  });

  it('R9: the spec commit has the author of the start of the task', async () => {
    const e = await withBranch({});
    e.task.gitAuthor = { name: 'Old Author', email: 'old@example.com' };
    await e.activities.commitSpec({ taskId: 1, version: 1 });
    expect(author(e)).toBe('Old Author <old@example.com>');
  });

  it('R9, R10: a task with no saved values uses the current configuration', async () => {
    const { github, calls } = recordingGitHub();
    const e = await withBranch({ github });
    expect(e.task.githubWrite).toBeNull();
    expect(e.task.gitAuthor).toBeNull();
    await e.activities.commitSpec({ taskId: 1, version: 1 });
    expect(author(e)).toBe('Test Factory <factory@example.com>');
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(calls.upsertPullRequest).toHaveLength(1);
  });
});

describe('finishConflictRound', () => {
  let env: Env | null = null;
  afterEach(() => {
    env?.cleanup();
    env = null;
  });
  const repo = { repo: 'test/demo', baseBranch: 'main', baseSha: 'abcdef1234567890', conflictFiles: ['a.txt', 'b.ts'] };

  it('R9/R10: comments the base commit and the conflict files on the PR, and clears the mark', async () => {
    const { github, calls } = recordingGitHub();
    env = await activityEnv({ github });
    env.task.prNumber = 9;
    env.task.prConflictBase = 'main';
    await env.activities.finishConflictRound({ taskId: 1, repos: [repo] });
    expect(calls.comment).toHaveLength(1);
    const [, number, body] = calls.comment[0] as [unknown, number, string];
    expect(number).toBe(9);
    expect(body).toContain('`main` at abcdef1');
    expect(body).toContain('`a.txt`, `b.ts`');
    expect(env.task.prConflictBase).toBeNull();
  });

  it('R9: a clean merge tells "no conflicts"', async () => {
    const { github, calls } = recordingGitHub();
    env = await activityEnv({ github });
    env.task.prNumber = 9;
    await env.activities.finishConflictRound({ taskId: 1, repos: [{ ...repo, conflictFiles: [] }] });
    expect(calls.comment[0]?.[2]).toContain('no conflicts');
  });

  it('R9: a failed comment does not fail the activity, and the mark is cleared', async () => {
    const { github } = recordingGitHub();
    env = await activityEnv({
      github: {
        ...github,
        comment: async () => {
          throw new Error('GitHub down');
        },
      },
    });
    env.task.prNumber = 9;
    env.task.prConflictBase = 'main';
    await env.activities.finishConflictRound({ taskId: 1, repos: [repo] });
    expect(env.task.prConflictBase).toBeNull();
  });

  it('with no PR, it writes no comment and clears the mark', async () => {
    const { github, calls } = recordingGitHub();
    env = await activityEnv({ github });
    env.task.prConflictBase = 'main';
    await env.activities.finishConflictRound({ taskId: 1, repos: [repo] });
    expect(calls.comment).toEqual([]);
    expect(env.task.prConflictBase).toBeNull();
  });
});

describe('a usual task with a with repository branch', () => {
  let env: Env | null = null;
  afterEach(() => env?.cleanup());
  const author = { name: 'Test', email: 'test@example.com' };
  const settings = {
    repo: 'test/extra',
    auth: { kind: 'token' as const, tokenEnv: 'TEST_GITHUB_TOKEN' },
    label: 'factory',
    branch: 'develop',
  };

  const setup = async (o: { withRepos?: string[]; targetBranch?: string } = {}) => {
    const { github, calls } = recordingGitHub();
    const e = await activityEnv({
      agents: { 'git-edit': new GitEditAgent({}) },
      pipeline: defaultPipeline('git-edit'),
      withRepos: o.withRepos ?? ['test/extra@develop'],
      github,
    });
    env = e;
    if (o.targetBranch) {
      git(e.origin, 'branch', o.targetBranch, 'main');
      e.task.targetBranch = o.targetBranch;
    }
    e.specs.push({ version: 1, content: '# Spec', mermaidErrors: [] });
    await e.activities.commitSpec({ taskId: 1, version: 1 });
    return { e, calls };
  };

  const changeWith = async (e: Env, baseRef: string) => {
    await e.mirror.fetch(settings);
    await e.mirror.fetchBranch(settings, 'develop');
    const head = await e.mirror.commitFile(at('test/extra'), {
      branch: 'factory/1',
      baseRef,
      path: 'extra.txt',
      content: 'extra\n',
      message: 'Change extra',
      author,
    });
    e.taskRepos.push({ repo: 'test/extra', branch: 'factory/1', headSha: head, prNumber: null, prUrl: null });
    return head;
  };

  it('R9: the task branch of the with repository starts from develop and the PR has base develop', async () => {
    const { e, calls } = await setup();
    const head = await changeWith(e, 'refs/remotes/origin/develop');
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    const withPr = calls.upsertPullRequest.find((p) => p.repo === 'test/extra');
    expect(withPr).toMatchObject({ head: 'factory/1', base: 'develop' });
    expect(git(e.origins.get('test/extra')!, 'rev-parse', 'refs/heads/factory/1').trim()).toBe(head);
    expect(git(e.mirrorPathOf('test/extra'), 'rev-list', '--count', 'origin/develop..factory/1').trim()).toBe('1');
  });

  it('R9: task.targetBranch does not change the base of the with repository', async () => {
    const { e, calls } = await setup({ targetBranch: 'release' });
    await changeWith(e, 'refs/remotes/origin/develop');
    await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(calls.upsertPullRequest.find((p) => p.repo === 'test/extra')?.base).toBe('develop');
    expect(calls.upsertPullRequest.find((p) => p.repo === 'test/demo')?.base).toBe('release');
  });

  it('R9: a missing with branch is a non-retryable error', async () => {
    const { e } = await setup();
    await changeWith(e, 'refs/remotes/origin/develop');
    git(e.origins.get('test/extra')!, 'branch', '-D', 'develop');
    const err = await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] }).catch((x) => x);
    expect(err).toBeInstanceOf(ApplicationFailure);
    expect(err.nonRetryable).toBe(true);
    expect(err.message).toContain('develop');
  });
});
