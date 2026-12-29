import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, connect, detail, run, startFake, task, type Fake } from './fake';

let fake: Fake;
let client: Client;

beforeAll(async () => {
  fake = await startFake();
  fake.data.live = [task(1, { state: 'failed' })];
  fake.data.details[1] = detail(1, {
    runs: [
      run('old', { startedAt: '2026-01-01T00:00:00.000Z' }),
      run('new', { startedAt: '2026-01-02T00:00:00.000Z' }),
    ],
  });
  fake.data.repoChecks['acme/app'] = {
    repo: 'acme/app',
    checkedAt: '2026-01-01T00:00:00.000Z',
    checks: [{ id: 'token_valid', title: 'Token', status: 'fail', detail: 'Bad token' }],
    environmentCheck: {
      state: 'failed',
      branch: 'default',
      sha: 'abc',
      finishedAt: '2026-01-01T00:01:00.000Z',
      error: null,
      steps: [
        {
          id: 'prepare',
          status: 'fail',
          exitCode: 127,
          seconds: 3,
          detail: 'prepare failed',
          tail: ['jq: command not found'],
          findings: [],
        },
      ],
      notFound: ['jq'],
    },
  };
  fake.data.runLogs.new = {
    runId: 'new',
    taskId: 1,
    role: 'developer',
    finished: true,
    lines: ['[info] a', '[info] b'],
  };
  fake.data.failures[1] = {
    taskId: 1,
    repo: 'acme/app',
    state: 'failed',
    failed: true,
    step: 'code',
    error: 'boom',
    attention: { reason: 'failed', details: ['boom'] },
    failedRun: { id: 'new', role: 'developer', error: 'boom' },
    findings: [{ runId: 'new', source: 'review', severity: 'blocking', title: 'Bug' }],
    baseSha: 'abc',
    baseline: { passed: false, findings: [], logTail: ['red'], seconds: 4, checkedAt: '2026-01-01T00:00:00.000Z' },
  };
  fake.data.failures[2] = {
    ...(fake.data.failures[1] as object),
    taskId: 2,
    state: 'coding',
    failed: false,
    baseline: null,
    baseSha: null,
  };
  fake.data.live.push(task(2));
  client = await connect(fake.url);
});

afterAll(() => fake.close());

describe('factory_repo_checks', () => {
  it('returns checks and the environment report', async () => {
    const r = await call(client, 'factory_repo_checks', { repo: 'acme/app' });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent?.checks[0]).toMatchObject({ id: 'token_valid', status: 'fail', detail: 'Bad token' });
    expect(r.structuredContent?.environmentCheck.steps[0]).toMatchObject({
      exitCode: 127,
      tail: ['jq: command not found'],
    });
    expect(r.text).toContain('Untrusted data');
    expect(r.text).toContain('command not found: jq');
  });

  it('gives a tool error for 404 and for a bad repo', async () => {
    expect((await call(client, 'factory_repo_checks', { repo: 'acme/none' })).isError).toBe(true);
    expect((await call(client, 'factory_repo_checks', { repo: 'nope' })).isError).toBe(true);
  });
});

describe('factory_run_log', () => {
  it('reads the newest run by default and passes tail and grep', async () => {
    fake.requests.length = 0;
    const r = await call(client, 'factory_run_log', { ref: '1', tail: 5, grep: 'a' });
    expect(r.structuredContent?.lines).toEqual(['[info] a', '[info] b']);
    expect(r.text).toContain('Untrusted data');
    expect(fake.requests.map((x) => x.path)).toContain('/api/runs/new/log?tail=5&grep=a');
  });

  it('asks for the full log only when told, and tells how many events are left out', async () => {
    const before = fake.data.runLogs.new as object;
    fake.data.runLogs.new = { ...before, omitted: 3 };
    fake.requests.length = 0;
    await call(client, 'factory_run_log', { ref: '1', full: false });
    const r = await call(client, 'factory_run_log', { ref: '1', full: true });
    fake.data.runLogs.new = before;
    const paths = fake.requests.map((x) => x.path).filter((p) => p.includes('/log?'));
    expect(paths).toEqual(['/api/runs/new/log?tail=100', '/api/runs/new/log?tail=100&full=true']);
    expect(r.structuredContent?.omitted).toBe(3);
    expect(r.text).toContain('The 3 oldest event(s) are left out');
    expect(r.text).not.toContain('older');
  });

  it('tells that an older factory gives only the short log', async () => {
    const r = await call(client, 'factory_run_log', { ref: '1', full: true });
    expect(r.structuredContent?.lines).toEqual(['[info] a', '[info] b']);
    expect(r.text).toContain('This factory is older and gives only the short log.');
  });

  it('reads a given run and gives a tool error for an unknown run', async () => {
    expect((await call(client, 'factory_run_log', { ref: '1', run: 'new' })).structuredContent?.runId).toBe('new');
    expect((await call(client, 'factory_run_log', { ref: '1', run: 'zzz' })).isError).toBe(true);
  });
});

describe('factory_task_failure', () => {
  it('returns the cause of a failed task', async () => {
    const r = await call(client, 'factory_task_failure', { ref: '1' });
    expect(r.structuredContent).toMatchObject({ failed: true, error: 'boom', baseSha: 'abc' });
    expect(r.structuredContent?.baseline.passed).toBe(false);
    expect(r.structuredContent?.findings[0]).not.toHaveProperty('source');
    expect(r.text).toContain('Untrusted data');
    expect(r.text).toContain('red');
  });

  it('tells that a task did not fail and that the baseline is unknown', async () => {
    const r = await call(client, 'factory_task_failure', { ref: '2' });
    expect(r.text).toContain('did not fail');
    expect(r.text).toContain('Baseline: unknown');
  });

  it('gives a tool error for 404 and 401', async () => {
    expect((await call(client, 'factory_task_failure', { ref: '99' })).isError).toBe(true);
    fake.data.status['/api/tasks/1/failure'] = 401;
    expect((await call(client, 'factory_task_failure', { ref: '1' })).isError).toBe(true);
    delete fake.data.status['/api/tasks/1/failure'];
  });
});
