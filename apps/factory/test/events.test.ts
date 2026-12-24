import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RunEvent } from '@ai-factory/shared';
import { LogTail, Redactor, RunEventLog } from '../src/events/log';
import { SimulatedAgent } from '../src/agent/simulated';
import { SimulatedRunner } from '../src/runner/simulated';
import type { Runner } from '../src/runner/types';
import type { IssueSnapshot } from '../src/domain/issue';
import { defaultPipeline } from './helpers/defaults';

const dir = () => mkdtempSync(join(tmpdir(), 'factory-test-'));

describe('RunEventLog', () => {
  it('numbers events, hides secrets, and continues the numbers after a reopen', async () => {
    const path = join(dir(), 'run.jsonl');
    const redactor = new Redactor(['MY_TOKEN'], { MY_TOKEN: 'ghp_secret_value_123' });
    const log = new RunEventLog(path, 7, 'run-1', redactor);
    log.emit('agent', { type: 'log', level: 'info', text: 'token ghp_secret_value_123 here' });
    log.emit('agent', { type: 'message', role: 'assistant', text: 'hello' });
    expect(readFileSync(path, 'utf8')).not.toContain('ghp_secret_value_123');

    const again = new RunEventLog(path, 7, 'run-1', redactor);
    again.emit('factory', { type: 'log', level: 'info', text: 'after restart' });

    const events = await new LogTail(path).read();
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(events[0]).toMatchObject({ v: 1, taskId: 7, runId: 'run-1', source: 'agent', text: 'token *** here' });
  });

  it('hides a secret with a quote, a backslash, and a line break (R1, R2, R4, R5)', async () => {
    const path = join(dir(), 'run.jsonl');
    const secret = 'pa"ss\\word\nline-two-secret';
    const log = new RunEventLog(path, 1, 'r', new Redactor(['S'], { S: secret }));
    log.emit('agent', { type: 'log', level: 'info', text: `before ${secret} after` });
    log.emit('agent', { type: 'tool.call', callId: 'c1', name: 'bash', input: `run ${secret}` });
    const raw = readFileSync(path, 'utf8');
    expect(raw).not.toContain(secret);
    expect(raw).not.toContain(JSON.stringify(secret).slice(1, -1));
    for (const line of raw.trimEnd().split('\n')) expect(() => JSON.parse(line)).not.toThrow();
    const events = await new LogTail(path).read();
    expect(events[0]).toMatchObject({ text: 'before *** after' });
    expect(events[1]).toMatchObject({ input: 'run ***' });
  });

  it('does not read a byte two times when calls overlap (R11, R12)', async () => {
    const path = join(dir(), 'run.jsonl');
    const log = new RunEventLog(path, 1, 'r', new Redactor([]));
    for (let i = 0; i < 20; i++) log.emit('agent', { type: 'log', level: 'info', text: `a${i}` });
    const tail = new LogTail(path);
    const [x, y] = await Promise.all([tail.read(), tail.read()]);
    for (let i = 0; i < 5; i++) log.emit('agent', { type: 'log', level: 'info', text: `b${i}` });
    const z = await tail.read();
    expect([...x, ...y, ...z].map((e) => e.seq)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  });

  it('reads only complete new lines', async () => {
    const path = join(dir(), 'run.jsonl');
    const log = new RunEventLog(path, 1, 'r', new Redactor([]));
    const tail = new LogTail(path);
    log.emit('agent', { type: 'log', level: 'info', text: 'a' });
    expect((await tail.read()).length).toBe(1);
    expect((await tail.read()).length).toBe(0);
    log.emit('agent', { type: 'log', level: 'info', text: 'b' });
    expect((await tail.read()).map((e) => (e as RunEvent & { text: string }).text)).toEqual(['b']);
  });
});

function forwardOnly(r: Runner): Runner {
  return {
    name: r.name,
    type: r.type,
    host: r.host,
    slots: r.slots,
    setupSeconds: r.setupSeconds,
    start: (...a) => r.start(...a),
    copyIn: (...a) => r.copyIn(...a),
    exec: (...a) => r.exec(...a),
    execDetached: (...a) => r.execDetached(...a),
    follow: (...a) => r.follow(...a),
    inspect: (...a) => r.inspect(...a),
    copyOut: (...a) => r.copyOut(...a),
    remove: (...a) => r.remove(...a),
    listOrphans: (...a) => r.listOrphans(...a),
    health: () => r.health(),
    lockTools: (...a) => r.lockTools(...a),
  };
}

describe('SimulatedAgent', () => {
  const issue = (body: string): IssueSnapshot => ({
    repo: 'a/b',
    number: 1,
    title: 'T',
    body,
    url: 'u',
    comments: [],
    readAt: new Date().toISOString(),
  });

  async function run(
    role: 'spec' | 'code' | 'review' | 'qa',
    body: string,
    extra: { round?: number; previousOutcomes?: never[] | 'failed'[]; checkpoint?: Uint8Array; wrap?: boolean } = {},
  ) {
    const inner = new SimulatedRunner('sim', 'local', 1, 600);
    const runner: Runner = extra.wrap ? forwardOnly(inner) : inner;
    const events: string[] = [];
    const full: { type: string; [k: string]: unknown }[] = [];
    const ws = await runner.start({ taskId: 1, runId: 'r', image: 'x', env: {} }, () => undefined);
    const p = defaultPipeline('simulated');
    const step = [p.spec, p.code, ...p.checks].find((s) => s.role === role)!;
    const result = await new SimulatedAgent(0.05).run(
      {
        taskId: 1,
        runId: 'r',
        step,
        round: extra.round ?? 0,
        attempt: 1,
        previousOutcomes: extra.previousOutcomes ?? [],
        issue: issue(body),
        checkpoint: extra.checkpoint ?? null,
        comments: [],
        problem: null,
        specBase: null,
        instruction: null,
        check: null,
        prepare: null,
        findings: [],
        spec: null,
      },
      {
        runner,
        workspace: ws,
        emit: (_s, b) => {
          events.push(b.type);
          full.push(b as never);
        },
        signal: new AbortController().signal,
      },
    );
    return { result, events, full };
  }

  it('returns a checkpoint that grows with each step', async () => {
    const first = await run('spec', 'text');
    expect(first.result.outcome).toBe('succeeded');
    const second = await run('code', 'text', { checkpoint: first.result.checkpoint! });
    const notes = new TextDecoder().decode(second.result.checkpoint!);
    expect(notes.split('\n')).toHaveLength(2);
    expect(second.events).toContain('usage');
    expect(second.result.usage.costUsd).toBeGreaterThan(0);
  });

  it('fails the code step one time with sim:fail', async () => {
    expect((await run('code', 'sim:fail')).result.outcome).toBe('failed');
    expect((await run('code', 'sim:fail', { previousOutcomes: ['failed'] })).result.outcome).toBe('succeeded');
  });

  it('shows the original command and the exit code of a simulated exec (R7)', async () => {
    const { full } = await run('code', 'sim:fail');
    expect(full.find((e) => e.type === 'tool.call' && e.input === './gradlew test')).toBeDefined();
    expect(full.find((e) => e.type === 'tool.result' && String(e.output).startsWith('exit code 1'))).toBeDefined();
  });

  it('returns its files on a runner that forwards only the Runner methods (R9)', async () => {
    const { result } = await run('spec', 'text', { wrap: true });
    expect(Object.keys(result.outputs).sort()).toEqual(['out/notes.md', 'out/questions.json', 'out/spec.md']);
  });

  it('returns a blocking review finding only in the first round with sim:review', async () => {
    const r0 = await run('review', 'sim:review');
    expect(r0.result.findings.some((f) => f.severity === 'blocking')).toBe(true);
    const r1 = await run('review', 'sim:review', { round: 1 });
    expect(r1.result.findings.some((f) => f.severity === 'blocking')).toBe(false);
  });

  it('stops when the signal aborts', async () => {
    const runner = new SimulatedRunner('sim', 'local', 1, 600);
    const ws = await runner.start({ taskId: 1, runId: 'r', image: 'x', env: {} }, () => undefined);
    const ac = new AbortController();
    const p = defaultPipeline('simulated');
    const promise = new SimulatedAgent(5).run(
      {
        taskId: 1,
        runId: 'r',
        step: p.code,
        round: 0,
        attempt: 1,
        previousOutcomes: [],
        issue: issue(''),
        checkpoint: null,
        findings: [],
        spec: null,
        comments: [],
        problem: null,
        specBase: null,
        instruction: null,
        check: null,
        prepare: null,
      },
      { runner, workspace: ws, emit: () => ac.abort(), signal: ac.signal },
    );
    await expect(promise).rejects.toThrow(/cancelled/);
  });
});
