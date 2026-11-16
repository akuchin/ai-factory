import { execFileSync } from 'node:child_process';
import { ApplicationFailure } from '@temporalio/common';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultPipeline, TASK_STATE_INFO } from '@ai-factory/shared';
import { SIMULATED_SHA } from '../src/agent/simulated';
import { specPathFor } from '../src/pipeline/load';
import { activityEnv, GitEditAgent, recordingGitHub } from './helpers/activities-env';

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

  it('T6: pushes the branch, opens the PR, and publishes the status', async () => {
    const { github, calls } = recordingGitHub();
    const e = await withBranch({ github });
    const r = await e.activities.openPullRequest({ taskId: 1, draft: true, findings: [] });
    expect(git(e.origin, 'rev-parse', 'refs/heads/factory/1').trim()).toBe(e.branches[0]!.head);
    expect(calls.upsertPullRequest).toHaveLength(1);
    expect(calls.upsertPullRequest[0]).toMatchObject({ head: 'factory/1', base: 'main', draft: true });
    expect(calls.upsertPullRequest[0]!.body).toContain('Add the approved spec v1 for #1');
    expect(e.prs).toEqual([{ number: 7, url: 'https://github.com/test/demo/pull/7' }]);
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

  it('T8: a GitHub error in the announcement does not stop the activity', async () => {
    const { github } = recordingGitHub();
    const e = await withBranch({
      github: {
        ...github,
        setStatusLabel: async () => {
          throw new Error('label failed');
        },
      },
    });
    const r = await e.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    expect(r.note).toMatch(/^PR test\/demo#7\./);
    expect(e.prs).toHaveLength(1);
  });
});
