import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, connect, startFake, task, type Fake } from './fake';

let fake: Fake;
let client: Client;

beforeAll(async () => {
  fake = await startFake();
  fake.data.live = [task(1), task(2, { state: 'failed' }), task(3, { state: 'spec_review' })];
  client = await connect(fake.url);
});

afterAll(() => fake.close());

describe('factory_status', () => {
  it('gives the queue by default', async () => {
    const r = await call(client, 'factory_status');
    expect(r.structuredContent?.queue.counts).toEqual({ active: 1, waiting_human: 1, failed: 1, done: 0 });
    expect(r.structuredContent?.queue.attention.map((t: { id: number }) => t.id)).toEqual([2, 3]);
    expect(r.structuredContent?.runners).toBeUndefined();
  });

  it('gives runners', async () => {
    const r = await call(client, 'factory_status', { include: ['runners'] });
    expect(r.structuredContent?.runners[0]).toMatchObject({ name: 'local', busy: 1, slots: 2 });
    expect(r.structuredContent?.queue).toBeUndefined();
  });

  it('gives repositories', async () => {
    const r = await call(client, 'factory_status', { include: ['repositories'] });
    expect(r.structuredContent?.repositories[0]).toMatchObject({ repo: 'acme/app', failedChecks: ['Token'] });
  });

  it('gives flow and sends the period', async () => {
    const r = await call(client, 'factory_status', { include: ['flow'], period: '7d' });
    expect(r.structuredContent?.flow).toMatchObject({ leadTimeCount: 3, openPrs: 2, spendUsd: 12.5 });
    expect(fake.requests.some((q) => q.path === '/api/reports/flow?from=7d')).toBe(true);
  });
});
