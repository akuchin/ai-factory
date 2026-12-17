import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { issueBase, validateBaseBranch } from '../src/domain/issue-base';
import type { AgentInput } from '../src/agent/types';
import { activityEnv, GitEditAgent, recordingGitHub } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';

const textSource = { source: 'text', prefix: 'Target:' } as const;

describe('issue base branch', () => {
  it('matches the literal configured prefix at the start of a line and preserves branch case', async () => {
    expect(await issueBase('Details\r\n  [base]: feature/Example  \r\nMore details', '[Base]:')).toEqual({
      branch: 'feature/Example',
    });
    expect(await issueBase('See Target: main\nOther: release', 'Target:')).toEqual({ branch: null });
  });

  it.each(['release..bad', '-option', '@{-1}', 'bad branch'])('rejects invalid branch %s', async (branch) => {
    expect((await issueBase(`Target:${branch}`, 'Target:')).error).toMatch(/valid Git branch/);
  });

  it('rejects repeated directives even when the branches agree', async () => {
    expect((await issueBase('Target:main\ntarget: main', 'Target:')).error).toMatch(/only one/);
  });

  it('does not read a branch from the next line', async () => {
    expect((await issueBase('Release: \nmain', 'Release:')).error).toContain('Release:');
  });

  it('accepts empty text as no selection and rejects a non-text field value', async () => {
    expect(await validateBaseBranch('  ', 'The field')).toEqual({ branch: null });
    expect((await validateBaseBranch(42, 'The field')).error).toMatch(/text value/);
  });
});

describe('task base selection', () => {
  let env: Awaited<ReturnType<typeof activityEnv>> | null = null;
  afterEach(() => env?.cleanup());

  it('freezes the selected branch before creating the task branch and PR', async () => {
    const { github, calls } = recordingGitHub();
    let runnerBase: string | undefined;
    class BaseAgent extends GitEditAgent {
      override async run(input: AgentInput) {
        runnerBase = input.repository?.defaultBranch;
        return super.run(input);
      }
    }
    env = await activityEnv({
      issueBody: 'Details\nTarget: BU-master',
      agents: { 'git-edit': new BaseAgent({ 'change.txt': 'change' }) },
      docker: true,
      github,
      baseBranch: textSource,
    });
    env.task.baseBranchInitialized = false;
    const origin = env.origin;
    const git = (...args: string[]) => execFileSync('git', ['-C', origin, ...args], { encoding: 'utf8' }).trim();
    const main = git('rev-parse', 'main');
    const tree = git('rev-parse', 'main^{tree}');
    const release = git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit-tree',
      tree,
      '-p',
      main,
      '-m',
      'Release commit',
    );
    git('update-ref', 'refs/heads/BU-master', release);
    expect((await env.activities.loadPipeline({ taskId: 1 })).ok).toBe(true);
    expect(env.task.baseBranch).toBe('BU-master');
    env.issue.body = 'Target: main';
    expect((await env.activities.loadPipeline({ taskId: 1 })).ok).toBe(true);
    expect(env.task.baseBranch).toBe('BU-master');

    env.extra.pipeline = defaultPipeline('git-edit');
    env.specs.push({ version: 1, content: '# Spec', mermaidErrors: [] });
    await env.activities.commitSpec({ taskId: 1, version: 1 });
    const result = await env.run(env.stepInput('code', { agent: 'git-edit' }));
    expect(result.outcome).toBe('succeeded');
    expect(runnerBase).toBe('BU-master');
    await env.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(calls.upsertPullRequest[0]).toMatchObject({ base: 'BU-master', enforceBase: true });
    execFileSync('git', ['-C', env.mirrorPath, 'merge-base', '--is-ancestor', release, 'factory/1']);
  });

  it('fails before a run when the selected branch is missing', async () => {
    env = await activityEnv({ baseBranch: textSource, issueBody: 'Target: missing' });
    env.task.baseBranchInitialized = false;
    const result = await env.activities.loadPipeline({ taskId: 1 });
    expect(result).toEqual({ ok: false, error: 'The base branch missing of test/demo does not exist.' });
    expect(env.task.baseBranchInitialized).toBe(false);
    execFileSync('git', ['-C', env.origin, 'branch', 'missing', 'main']);
    expect((await env.activities.loadPipeline({ taskId: 1 })).ok).toBe(true);
    expect(env.task.baseBranch).toBe('missing');
  });

  it('allows a retry after duplicate description lines are removed and ignores comments', async () => {
    env = await activityEnv({ baseBranch: textSource, issueBody: 'Target: main\nTarget: release' });
    env.task.baseBranchInitialized = false;
    expect(await env.activities.loadPipeline({ taskId: 1 })).toEqual({
      ok: false,
      error: 'Use only one "Target:" line in the issue description.',
    });
    expect(env.task.baseBranchInitialized).toBe(false);
    env.issue.body = '';
    env.issue.comments.push({ author: 'user', body: 'Target: missing', createdAt: '2026-01-01T00:00:00Z' });
    expect((await env.activities.loadPipeline({ taskId: 1 })).ok).toBe(true);
    expect(env.task.baseBranch).toBeNull();
  });

  it('requires the selected branch in every with repository', async () => {
    env = await activityEnv({
      withRepos: ['test/extra'],
      baseBranch: textSource,
      issueBody: 'Target: BU-master',
    });
    env.task.baseBranchInitialized = false;
    execFileSync('git', ['-C', env.origin, 'branch', 'BU-master', 'main']);
    expect(await env.activities.loadPipeline({ taskId: 1 })).toEqual({
      ok: false,
      error: 'The base branch BU-master of test/extra does not exist.',
    });
  });

  it('keeps the default selection and rejects an epic with a custom base', async () => {
    env = await activityEnv({ issueBody: 'Target: BU-master' });
    env.task.baseBranchInitialized = false;
    expect((await env.activities.loadPipeline({ taskId: 1 })).ok).toBe(true);
    expect(env.task.baseBranch).toBeNull();
    expect(env.task.baseBranchInitialized).toBe(true);
    env.task.baseBranch = 'BU-master';
    await expect(env.activities.makeEpic({ taskId: 1 })).rejects.toThrow('cannot become an epic');
  });

  it('uses a named field value and freezes it when the issue value changes', async () => {
    env = await activityEnv({
      baseBranch: { source: 'field', fieldName: 'Release branch' },
      issueBody: 'Target: main',
      issueFieldValue: 'release/candidate',
    });
    execFileSync('git', ['-C', env.origin, 'branch', 'release/candidate', 'main']);
    env.task.baseBranchInitialized = false;
    expect((await env.activities.loadPipeline({ taskId: 1 })).ok).toBe(true);
    expect(env.task.baseBranch).toBe('release/candidate');
    env.setIssueFieldValue('main');
    expect((await env.activities.loadPipeline({ taskId: 1 })).ok).toBe(true);
    expect(env.task.baseBranch).toBe('release/candidate');
  });

  it('uses the repository default for an empty field even with a directive in the body', async () => {
    env = await activityEnv({
      baseBranch: { source: 'field', fieldName: 'Release branch' },
      issueFieldValue: '',
      issueBody: 'Target: BU-master',
    });
    env.task.baseBranchInitialized = false;
    expect((await env.activities.loadPipeline({ taskId: 1 })).ok).toBe(true);
    expect(env.task.baseBranch).toBeNull();
    expect(env.task.baseBranchInitialized).toBe(true);
  });
});
