import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type PipelineCheck, ZERO_USAGE } from '@ai-factory/shared';
import type { Agent, AgentInput, AgentResult } from '../src/agent/types';
import { SimulatedRunner } from '../src/runner/simulated';
import type { EpicSyncResult } from '../src/temporal/epic';
import type { SyncTaskResult } from '../src/temporal/sync';
import { activityEnv, recordingGitHub } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';

type Env = Awaited<ReturnType<typeof activityEnv>>;
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
const author = { name: 'Test', email: 'test@example.com' };
const CHECK: PipelineCheck = { script: 'true', source: '.ai-factory/check.sh', maxSeconds: 60 };

class PlainAgent implements Agent {
  readonly id: string = 'check-only';
  readonly requiredRunnerType = 'docker' as const;
  readonly usesRepository = true;
  readonly usesWorkspaceInputs = true;
  readonly defaultImage = 'test/check-only';
  readonly inputs: AgentInput[] = [];
  runs = 0;
  modelFor(): string | null {
    return null;
  }
  async run(): Promise<AgentResult> {
    this.runs++;
    return this.ok();
  }
  protected ok(): AgentResult {
    return { outcome: 'succeeded', summary: 'ok', checkpoint: null, outputs: {}, findings: [], usage: ZERO_USAGE };
  }
}

class CheckOnlyAgent extends PlainAgent {
  async prepareForCheck(input: AgentInput): Promise<AgentResult> {
    this.inputs.push(input);
    return this.ok();
  }
}

function checkRunner(exitCode: number) {
  const checks: { env: Record<string, string> }[] = [];
  const runner = new SimulatedRunner('test-docker', 'local', 2, (cmd, ws) => {
    if (cmd.join(' ').includes('/work/check/check.sh')) {
      checks.push({ env: ws.env });
      return { stdout: ['check output'], exitCode, durationMs: 0 };
    }
    return { stdout: [], exitCode: 0, durationMs: 0 };
  });
  Object.defineProperty(runner, 'type', { value: 'docker' });
  return { runner, checks };
}

describe('syncTaskBranch', () => {
  let env: Env | null = null;
  let work: string | null = null;
  afterEach(() => {
    env?.cleanup();
    if (work) rmSync(work, { recursive: true, force: true });
    env = null;
    work = null;
  });

  async function setup(o: { withRepos?: string[]; exitCode?: number; plain?: boolean } = {}) {
    const agent = o.plain ? new PlainAgent() : new CheckOnlyAgent();
    const { runner, checks } = checkRunner(o.exitCode ?? 0);
    const { github } = recordingGitHub();
    const pipeline = { ...defaultPipeline('check-only') };
    const e = await activityEnv({ agents: { 'check-only': agent }, runner, github, withRepos: o.withRepos, pipeline });
    env = e;
    e.task.branch = 'factory/1';
    return { e, agent, checks, step: pipeline.code };
  }

  async function taskCommit(e: Env, repo: string, path: string, content: string) {
    await e.mirror.fetch({ repo, auth: { kind: 'token', tokenEnv: 'TEST_GITHUB_TOKEN' } });
    return e.mirror.commitFile(repo, {
      branch: 'factory/1',
      baseRef: 'refs/remotes/origin/main',
      path,
      content,
      message: `Task: ${path}`,
      author,
    });
  }

  function baseCommit(origin: string, path: string, content: string, branch = 'main') {
    work = work ?? mkdtempSync(join(tmpdir(), 'sync-work-'));
    const dir = join(work, String(Math.random()).slice(2));
    execFileSync('git', ['clone', '-q', origin, dir]);
    execFileSync('sh', ['-c', `printf '%s' "$2" > "$1"`, 'sh', join(dir, path), content]);
    git(dir, 'add', '-A');
    git(dir, '-c', 'user.name=P', '-c', 'user.email=p@example.com', 'commit', '-q', '-m', `Base: ${path}`);
    git(dir, 'push', '-q', 'origin', `HEAD:${branch}`);
    return git(dir, 'rev-parse', 'HEAD');
  }

  const sync = (
    e: Env,
    step: ReturnType<typeof defaultPipeline>['code'],
    check: PipelineCheck | null,
    checkedTips: Record<string, string> = {},
  ): Promise<SyncTaskResult> =>
    e.env.run(e.activities.syncTaskBranch, { taskId: 1, step, check, round: 0, prRound: 0, checkedTips });

  it('R9: a with repository with a branch merges origin/<branch>, not the default branch', async () => {
    const { e, step } = await setup({ withRepos: ['test/extra@develop'] });
    await taskCommit(e, 'test/demo', 'main-task.txt', 'x');
    const settings = { repo: 'test/extra', auth: { kind: 'token' as const, tokenEnv: 'TEST_GITHUB_TOKEN' } };
    await e.mirror.fetch(settings);
    await e.mirror.fetchBranch(settings, 'develop');
    const tip = await e.mirror.commitFile('test/extra', {
      branch: 'factory/1',
      baseRef: 'refs/remotes/origin/develop',
      path: 'task.txt',
      content: 't',
      message: 'Task',
      author,
    });
    e.taskRepos.push({ repo: 'test/extra', branch: 'factory/1', headSha: tip, prNumber: null, prUrl: null });
    const develop = baseCommit(e.origins.get('test/extra')!, 'dev.txt', 'd', 'develop');
    baseCommit(e.origins.get('test/extra')!, 'main.txt', 'm', 'main');
    const r = await sync(e, step, null);
    expect(r.result).toBe('merged');
    const merged = git(e.mirrorPathOf('test/extra'), 'rev-parse', 'refs/heads/factory/1');
    expect(git(e.mirrorPathOf('test/extra'), 'rev-list', '--parents', '-n', '1', merged).split(' ').slice(1)).toEqual([
      tip,
      develop,
    ]);
  });

  it('R2/R6: a clean merge runs the check once on the merge commit with no agent', async () => {
    const { e, agent, checks, step } = await setup();
    const tip = await taskCommit(e, 'test/demo', 'task.txt', 't');
    const base = baseCommit(e.origin, 'base.txt', 'b');
    const r = await sync(e, step, CHECK);
    expect(r.result).toBe('merged');
    expect(r.note).toBe('Merged main with no conflict. The check passed.');
    expect(r.check).toEqual({ passed: true, findings: [] });
    const merged = git(e.mirrorPath, 'rev-parse', 'refs/heads/factory/1');
    expect(git(e.mirrorPath, 'rev-list', '--parents', '-n', '1', merged).split(' ').slice(1)).toEqual([tip, base]);
    expect(checks).toHaveLength(1);
    expect(checks[0]?.env.FACTORY_STEP).toBe('sync');
    expect(checks[0]?.env.FACTORY_WITH).toBe('');
    expect(r.tips).toEqual({ 'test/demo': merged });
    expect(agent.runs).toBe(0);
    expect(agent.inputs).toHaveLength(1);
    expect(agent.inputs[0]?.repository?.branchTip).toBe(merged);
    expect(e.runs.map((x) => [x.step, x.state])).toEqual([['sync', 'succeeded']]);
  });

  it('R5: a retry after the ref moved runs the check; the checked tip gives up_to_date and no check', async () => {
    const { e, checks, step } = await setup({ exitCode: 1 });
    await taskCommit(e, 'test/demo', 'task.txt', 't');
    baseCommit(e.origin, 'base.txt', 'b');
    const first = await sync(e, step, CHECK);
    expect(first.result).toBe('merged');

    const retry = await sync(e, step, CHECK);
    expect(retry).toMatchObject({
      result: 'up_to_date',
      note: 'The base branch has no new commits. The tip has no passed check. The check failed.',
    });
    expect(retry.check?.passed).toBe(false);
    expect(checks).toHaveLength(2);

    const r = await sync(e, step, CHECK, first.tips);
    expect(r).toMatchObject({ result: 'up_to_date', note: 'The base branch has no new commits.', check: null });
    expect(checks).toHaveLength(2);
  });

  it('R11: the base is fetched one time, also with the check-only run', async () => {
    const { e, step } = await setup();
    await taskCommit(e, 'test/demo', 'task.txt', 't');
    baseCommit(e.origin, 'base.txt', 'b');
    const fetch = vi.spyOn(e.mirror, 'fetch');
    await sync(e, step, CHECK);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('R6: merge-tree runs one time for each repository', async () => {
    const { e, step } = await setup({ withRepos: ['test/extra'] });
    await taskCommit(e, 'test/demo', 'task.txt', 't');
    baseCommit(e.origin, 'base.txt', 'b');
    const extraTip = await taskCommit(e, 'test/extra', 'task.txt', 't');
    e.taskRepos.push({ repo: 'test/extra', branch: 'factory/1', headSha: extraTip, prNumber: null, prUrl: null });
    baseCommit(e.origins.get('test/extra') ?? '', 'base.txt', 'b');
    const plan = vi.spyOn(e.mirror, 'planSync');
    const r = await sync(e, step, null);
    expect(r.result).toBe('merged');
    expect(plan).toHaveBeenCalledTimes(2);
  });

  it('Update branch on GitHub: the sync takes the merge and runs the check', async () => {
    const { e, checks, step } = await setup();
    const pushed = await taskCommit(e, 'test/demo', 'task.txt', 't');
    git(e.mirrorPath, 'push', '-q', e.origin, `${pushed}:refs/heads/factory/1`);
    e.store.setPushedSha(1, null, pushed);
    const base = baseCommit(e.origin, 'base.txt', 'b');
    work = work ?? mkdtempSync(join(tmpdir(), 'sync-work-'));
    const clone = join(work, 'ub');
    execFileSync('git', ['clone', '-q', e.origin, clone]);
    git(clone, 'checkout', '-q', 'factory/1');
    git(
      clone,
      '-c',
      'user.name=P',
      '-c',
      'user.email=p@example.com',
      'merge',
      '-q',
      '--no-ff',
      '-m',
      'Merge branch main',
      'origin/main',
    );
    git(clone, 'push', '-q', 'origin', 'factory/1');
    const remote = git(clone, 'rev-parse', 'HEAD');

    const r = await sync(e, step, CHECK, { 'test/demo': pushed });
    expect(r.result).toBe('up_to_date');
    expect(r.note).toBe(
      'The base branch has no new commits. Took the merge of main from GitHub. The tip has no passed check. The check passed.',
    );
    expect(git(e.mirrorPath, 'rev-parse', 'refs/heads/factory/1')).toBe(remote);
    expect(r.repos[0]?.baseSha).toBe(base);
    expect(checks).toHaveLength(1);
  });

  it('R6: an agent without prepareForCheck gets run() once', async () => {
    const { e, agent, checks, step } = await setup({ plain: true });
    await taskCommit(e, 'test/demo', 'task.txt', 't');
    baseCommit(e.origin, 'base.txt', 'b');
    const r = await sync(e, step, CHECK);
    expect(r.check).toEqual({ passed: true, findings: [] });
    expect(checks).toHaveLength(1);
    expect(agent.runs).toBe(1);
  });

  it('R8: a failed check gives its blocking findings', async () => {
    const { e, step } = await setup({ exitCode: 1 });
    await taskCommit(e, 'test/demo', 'task.txt', 't');
    baseCommit(e.origin, 'base.txt', 'b');
    const r = await sync(e, step, CHECK);
    expect(r.result).toBe('merged');
    expect(r.check?.passed).toBe(false);
    expect(r.check?.findings[0]).toMatchObject({ severity: 'blocking', title: 'The check failed with exit code 1' });
    expect(e.runs.map((x) => [x.step, x.state])).toEqual([['sync', 'failed']]);
  });

  it('R7: with no check in the pipeline, it merges and starts no container', async () => {
    const { e, agent, checks, step } = await setup();
    await taskCommit(e, 'test/demo', 'task.txt', 't');
    const base = baseCommit(e.origin, 'base.txt', 'b');
    const r = await sync(e, step, null);
    expect(r).toEqual({
      result: 'merged',
      note: 'Merged main with no conflict.',
      check: null,
      repos: [{ repo: 'test/demo', baseBranch: 'main', baseSha: base, conflictFiles: [] }],
      tips: { 'test/demo': git(e.mirrorPath, 'rev-parse', 'refs/heads/factory/1') },
    });
    expect(agent.inputs).toHaveLength(0);
    expect(checks).toHaveLength(0);
    expect(e.runs).toHaveLength(0);
  });

  it('the base branch has no new commits: no change and no check', async () => {
    const { e, agent, step } = await setup();
    const tip = await taskCommit(e, 'test/demo', 'task.txt', 't');
    const r = await sync(e, step, CHECK, { 'test/demo': tip });
    expect(r).toMatchObject({ result: 'up_to_date', note: 'The base branch has no new commits.', check: null });
    expect(git(e.mirrorPath, 'rev-parse', 'refs/heads/factory/1')).toBe(tip);
    expect(agent.inputs).toHaveLength(0);
  });

  it('R5: a conflict in a with repository merges no repository', async () => {
    const { e, agent, step } = await setup({ withRepos: ['test/extra'] });
    const mainTip = await taskCommit(e, 'test/demo', 'task.txt', 't');
    const mainBase = baseCommit(e.origin, 'base.txt', 'b');
    const extraTip = await taskCommit(e, 'test/extra', 'same.txt', 'task');
    e.taskRepos.push({ repo: 'test/extra', branch: 'factory/1', headSha: extraTip, prNumber: null, prUrl: null });
    const extraBase = baseCommit(e.origins.get('test/extra') ?? '', 'same.txt', 'base');
    const r = await sync(e, step, CHECK);
    expect(r.result).toBe('conflict');
    expect(r.repos).toEqual([
      { repo: 'test/demo', baseBranch: 'main', baseSha: mainBase, conflictFiles: [] },
      { repo: 'test/extra', baseBranch: 'main', baseSha: extraBase, conflictFiles: ['same.txt'] },
    ]);
    expect(r.note).toBe('test/extra: conflict with main in same.txt.');
    expect(git(e.mirrorPath, 'rev-parse', 'refs/heads/factory/1')).toBe(mainTip);
    expect(git(e.mirrorPathOf('test/extra'), 'rev-parse', 'refs/heads/factory/1')).toBe(extraTip);
    expect(agent.inputs).toHaveLength(0);
  });

  it('with no task branch, it does nothing', async () => {
    const { e, step } = await setup();
    e.task.branch = null;
    const r = await sync(e, step, CHECK);
    expect(r.result).toBe('up_to_date');
    expect(r.check).toBeNull();
  });
});

describe('syncEpic and the merge of a story', () => {
  const EPIC = 'factory/epic-1';
  let env: Env | null = null;
  let work: string | null = null;
  afterEach(() => {
    env?.cleanup();
    if (work) rmSync(work, { recursive: true, force: true });
    env = null;
    work = null;
  });

  async function setup(o: { withRepos?: string[]; exitCode?: number } = {}) {
    const agent = new CheckOnlyAgent();
    const { runner, checks } = checkRunner(o.exitCode ?? 0);
    const { github } = recordingGitHub();
    const pipeline = { ...defaultPipeline('check-only') };
    const e = await activityEnv({
      agents: { 'check-only': agent, simulated: agent },
      runner,
      github,
      withRepos: o.withRepos,
      pipeline,
    });
    env = e;
    const mergeBranch = vi.fn();
    Object.assign(github, { mergeBranch });
    return { e, checks, step: pipeline.code, mergeBranch };
  }

  function commit(origin: string, branch: string, path: string, content: string, from = 'main') {
    work = work ?? mkdtempSync(join(tmpdir(), 'epic-sync-work-'));
    const dir = join(work, String(Math.random()).slice(2));
    execFileSync('git', ['clone', '-q', origin, dir]);
    git(dir, 'checkout', '-q', '-B', branch, `origin/${from}`);
    execFileSync('sh', ['-c', `printf '%s' "$2" > "$1"`, 'sh', join(dir, path), content]);
    git(dir, 'add', '-A');
    git(dir, '-c', 'user.name=P', '-c', 'user.email=p@example.com', 'commit', '-q', '-m', `Change: ${path}`);
    git(dir, 'push', '-q', '-f', 'origin', `HEAD:refs/heads/${branch}`);
    return git(dir, 'rev-parse', 'HEAD');
  }

  const originTip = (e: Env, repo: string, branch: string) =>
    git(e.origins.get(repo) ?? e.origin, 'rev-parse', `refs/heads/${branch}`);

  const syncEpic = (
    e: Env,
    step: ReturnType<typeof defaultPipeline>['code'],
    check: PipelineCheck | null,
  ): Promise<EpicSyncResult> => e.env.run(e.activities.syncEpic, { taskId: 1, step, check, round: 0, prRound: 0 });

  it('R5, R7: a new merge is checked, then pushed with no GitHub merge', async () => {
    const { e, checks, step, mergeBranch } = await setup();
    const epicTip = commit(e.origin, EPIC, 'epic.txt', 'e');
    commit(e.origin, 'main', 'base.txt', 'b');
    const r = await syncEpic(e, step, CHECK);
    expect(r.result).toBe('merged');
    expect(checks).toHaveLength(1);
    expect(checks[0]?.env.FACTORY_STEP).toBe('sync');
    const pushed = originTip(e, 'test/demo', EPIC);
    expect(pushed).not.toBe(epicTip);
    expect(git(e.origin, 'rev-list', '--parents', '-n', '1', pushed).split(' ')[1]).toBe(epicTip);
    expect(mergeBranch).not.toHaveBeenCalled();
  });

  it('R8: an epic branch that has the default branch gives up_to_date and no check', async () => {
    const { e, checks, step } = await setup();
    commit(e.origin, EPIC, 'epic.txt', 'e');
    const r = await syncEpic(e, step, CHECK);
    expect(r).toMatchObject({ result: 'up_to_date', findings: [] });
    expect(checks).toHaveLength(0);
  });

  it('R7: a failed check pushes nothing and gives the blocking findings', async () => {
    const { e, step } = await setup({ exitCode: 1 });
    const epicTip = commit(e.origin, EPIC, 'epic.txt', 'e');
    commit(e.origin, 'main', 'base.txt', 'b');
    const r = await syncEpic(e, step, CHECK);
    expect(r.result).toBe('check_failed');
    expect(r.findings[0]).toMatchObject({ severity: 'blocking', title: 'The check failed with exit code 1' });
    expect(originTip(e, 'test/demo', EPIC)).toBe(epicTip);
  });

  it('R6: a conflict in a with repository moves and pushes no repository and names the files', async () => {
    const { e, checks, step } = await setup({ withRepos: ['test/extra'] });
    const extra = e.origins.get('test/extra') ?? '';
    const mainTip = commit(e.origin, EPIC, 'epic.txt', 'e');
    commit(e.origin, 'main', 'base.txt', 'b');
    const extraTip = commit(extra, EPIC, 'same.txt', 'epic');
    commit(extra, 'main', 'same.txt', 'main');
    const r = await syncEpic(e, step, CHECK);
    expect(r.result).toBe('conflict');
    expect(r.note).toBe('test/extra: conflict with main in same.txt.');
    expect(r.repos.map((x) => [x.repo, x.conflictFiles])).toEqual([
      ['test/demo', []],
      ['test/extra', ['same.txt']],
    ]);
    expect(originTip(e, 'test/demo', EPIC)).toBe(mainTip);
    expect(originTip(e, 'test/extra', EPIC)).toBe(extraTip);
    expect(checks).toHaveLength(0);
  });

  it('R3, R4: the merge of a story needs the epic tip; the new commit has the tree of the story tip', async () => {
    const { e } = await setup();
    e.task.baseBranch = EPIC;
    e.task.branch = 'factory/1';
    const epicTip = commit(e.origin, EPIC, 'epic.txt', 'e');
    const storyTip = commit(e.origin, 'factory/1', 'story.txt', 's', EPIC);
    await e.mirror.fetch({ repo: 'test/demo', auth: { kind: 'token', tokenEnv: 'TEST_GITHUB_TOKEN' } });
    await e.mirror.fetchBranch(
      { repo: 'test/demo', auth: { kind: 'token', tokenEnv: 'TEST_GITHUB_TOKEN' } },
      'factory/1',
    );
    await e.mirror.setBranch('test/demo', 'factory/1', storyTip);
    const other = commit(e.origin, EPIC, 'other.txt', 'o');
    const moved = await e.env.run(e.activities.mergeStoryBranch, { taskId: 1 });
    expect(moved).toEqual({ merged: false, moved: true });
    expect(originTip(e, 'test/demo', EPIC)).toBe(other);

    await e.mirror.setBranch('test/demo', 'factory/1', other);
    const next = commit(e.origin, 'factory/2', 'story.txt', 's', EPIC);
    await e.mirror.fetchBranch(
      { repo: 'test/demo', auth: { kind: 'token', tokenEnv: 'TEST_GITHUB_TOKEN' } },
      'factory/2',
    );
    await e.mirror.setBranch('test/demo', 'factory/1', next);
    const merged = await e.env.run(e.activities.mergeStoryBranch, { taskId: 1 });
    expect(merged).toMatchObject({ merged: true });
    const pushed = originTip(e, 'test/demo', EPIC);
    expect(git(e.origin, 'rev-parse', `${pushed}^{tree}`)).toBe(git(e.origin, 'rev-parse', `${next}^{tree}`));
    expect(epicTip).not.toBe(other);
  });

  it('the merge of a story pushes its own commit when another story moved the local epic ref', async () => {
    const { e } = await setup();
    e.task.baseBranch = EPIC;
    e.task.branch = 'factory/1';
    commit(e.origin, EPIC, 'epic.txt', 'e');
    const storyTip = commit(e.origin, 'factory/1', 'story.txt', 's', EPIC);
    const auth = { repo: 'test/demo', auth: { kind: 'token' as const, tokenEnv: 'TEST_GITHUB_TOKEN' } };
    await e.mirror.fetch(auth);
    await e.mirror.fetchBranch(auth, 'factory/1');
    await e.mirror.setBranch('test/demo', 'factory/1', storyTip);
    const otherStory = commit(e.origin, 'factory/2', 'other.txt', 'o', EPIC);
    await e.mirror.fetchBranch(auth, 'factory/2');
    const otherStoryMoves = () => e.mirror.setBranch('test/demo', EPIC, otherStory);
    const push = e.mirror.push.bind(e.mirror);
    const pushCommit = e.mirror.pushCommit.bind(e.mirror);
    vi.spyOn(e.mirror, 'push').mockImplementation(async (r, branch, lease) => {
      await otherStoryMoves();
      return push(r, branch, lease);
    });
    vi.spyOn(e.mirror, 'pushCommit').mockImplementation(async (r, branch, sha, lease) => {
      await otherStoryMoves();
      return pushCommit(r, branch, sha, lease);
    });
    const merged = await e.env.run(e.activities.mergeStoryBranch, { taskId: 1 });
    expect(merged).toMatchObject({ merged: true });
    const pushed = originTip(e, 'test/demo', EPIC);
    expect(pushed).not.toBe(otherStory);
    expect(git(e.origin, 'rev-parse', `${pushed}^{tree}`)).toBe(git(e.origin, 'rev-parse', `${storyTip}^{tree}`));
    expect(await e.mirror.tip('test/demo', EPIC)).toBe(pushed);
  });
});
