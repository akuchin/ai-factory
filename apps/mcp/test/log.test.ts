import { MAX_FULL_LOG_CHARS, ZERO_USAGE } from '@ai-factory/shared';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FactoryClient } from '../src/client';
import { readRunEvents } from '../src/log';
import { call, connect, detail, eventStream, run, startFake, task, type Fake, type Loose } from './fake';

let fake: Fake;
let client: Client;

const lines = Array.from({ length: 6 }, (_, i) => ({
  type: 'log',
  level: 'info',
  text: `line ${i + 1}${i % 2 ? ' needle' : ''}`,
}));

beforeAll(async () => {
  fake = await startFake();
  fake.data.live = [task(1), task(2)];
  fake.data.details[1] = detail(1, {
    runs: [
      run('done-run', { startedAt: '2026-01-01T00:00:00.000Z' }),
      run('live-run', { state: 'running', finishedAt: null, startedAt: '2026-01-02T00:00:00.000Z' }),
    ] as never,
  });
  fake.data.details[2] = detail(2, { runs: [run('other-run')] as never });
  fake.data.events['done-run'] = {
    text: eventStream([
      ...lines,
      { type: 'tool.call', name: 'Bash', input: '{}' },
      { type: 'tool.result', name: 'Bash', ok: true, output: 'first\nsecond' },
      { type: 'finding', finding: { severity: 'major', title: 'Odd' } },
      { type: 'run.finished', outcome: 'failed', error: 'boom', usage: ZERO_USAGE },
    ]),
  };
  fake.data.events['live-run'] = {
    text: eventStream([{ type: 'log', level: 'info', text: 'working' }], false),
    hang: true,
  };
  client = await connect(fake.url);
});

afterAll(() => fake.close());

const logOf = (r: { structuredContent?: Record<string, Loose> }) => r.structuredContent?.log;

describe('run log', () => {
  it('turns events into lines', async () => {
    const r = await call(client, 'factory_task', { ref: '1', log: { run: 'done-run', tail: 500 } });
    expect(logOf(r).lines).toEqual([
      '[info] line 1',
      '[info] line 2 needle',
      '[info] line 3',
      '[info] line 4 needle',
      '[info] line 5',
      '[info] line 6 needle',
      'tool Bash',
      'result Bash: first',
      'finding [major] Odd',
      'run finished: failed: boom',
    ]);
    expect(logOf(r).finished).toBe(true);
  });

  it('gives the full log when asked', async () => {
    const r = await call(client, 'factory_task', { ref: '1', log: { run: 'done-run', full: true, grep: 'SECOND' } });
    expect(logOf(r)).toMatchObject({ lines: ['result Bash: first\nsecond'], omitted: 0 });
    const short = await call(client, 'factory_task', { ref: '1', log: { run: 'done-run', grep: 'second' } });
    expect(logOf(short).lines).toEqual([]);
    expect(logOf(short)).not.toHaveProperty('omitted');
  });

  it('tells how many of the oldest events the limit left out', async () => {
    const big = { type: 'log', level: 'info', text: 'x'.repeat(MAX_FULL_LOG_CHARS) };
    fake.data.events['other-run'] = { text: eventStream([big, big]) };
    const r = await call(client, 'factory_task', { ref: '2', log: { full: true } });
    expect(logOf(r).omitted).toBe(1);
    expect(r.text).toContain('The 1 oldest event(s) are left out');
  });

  it('gives the last lines with tail', async () => {
    const r = await call(client, 'factory_task', { ref: '1', log: { run: 'done-run', tail: 2 } });
    expect(logOf(r).lines).toEqual(['finding [major] Odd', 'run finished: failed: boom']);
  });

  it('gives only matching lines with grep, in any case', async () => {
    const r = await call(client, 'factory_task', { ref: '1', log: { run: 'done-run', grep: 'NEEDLE' } });
    expect(logOf(r).lines).toHaveLength(3);
    const t = await call(client, 'factory_task', { ref: '1', log: { run: 'done-run', grep: 'needle', tail: 1 } });
    expect(logOf(t).lines).toEqual(['[info] line 6 needle']);
  });

  it('stops waiting when an open stream sends nothing', { timeout: 2000 }, async () => {
    const read = await readRunEvents(new FactoryClient(fake.url, null), 'live-run', 20);
    expect(read).toMatchObject({ finished: false, events: [{ type: 'log', text: 'working' }] });
  });

  it('gives the newest run by default and tells that it continues', async () => {
    const r = await call(client, 'factory_task', { ref: '1', log: {} });
    expect(logOf(r)).toMatchObject({ runId: 'live-run', finished: false, lines: ['[info] working'] });
    expect(r.text).toContain('The run continues');
  });

  it('gives an error for a run of another task', async () => {
    const r = await call(client, 'factory_task', { ref: '1', log: { run: 'other-run' } });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('not a run of task #1');
  });
});
