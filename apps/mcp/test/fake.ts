import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TaskDetailDto, TaskDto } from '@ai-factory/shared';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { FactoryClient } from '../src/client';
import { createServer as createMcp } from '../src/server';

// biome-ignore lint/suspicious/noExplicitAny: test answers are read with no schema
export type Loose = any;

export interface Recorded {
  path: string;
  headers: IncomingMessage['headers'];
}

export interface FakeData {
  live: TaskDto[];
  finished: TaskDto[];
  details: Record<number, TaskDetailDto>;
  events: Record<string, { text: string; hang?: boolean }>;
  status: Record<string, number>;
  repoChecks: Record<string, unknown>;
  runLogs: Record<string, unknown>;
  failures: Record<number, unknown>;
}

export const task = (id: number, over: Partial<TaskDto> = {}): TaskDto =>
  ({
    id,
    kind: 'task',
    epicId: null,
    storyKey: '',
    storyPlan: null,
    repo: 'acme/app',
    tracker: 'github',
    issueKey: String(id),
    issueNumber: id,
    title: `Task ${id}`,
    issueUrl: '',
    workflowId: '',
    state: 'coding',
    step: 'code',
    stepState: null,
    round: 1,
    note: null,
    error: null,
    costUsd: 1.5,
    totalCostUsd: 1.5,
    prUrl: null,
    prNumber: null,
    prRepo: null,
    createdAt: new Date(1_700_000_000_000 + id * 1000).toISOString(),
    updatedAt: new Date(Date.now() - 3600_000).toISOString(),
    ...over,
  }) as unknown as TaskDto;

export const detail = (id: number, over: Partial<TaskDetailDto> = {}): TaskDetailDto =>
  ({
    ...task(id),
    attention: null,
    runs: [],
    spec: null,
    specVersions: [],
    epic: null,
    story: null,
    ...over,
  }) as unknown as TaskDetailDto;

export const run = (id: string, over: Record<string, unknown> = {}): Loose => ({
  id,
  role: 'developer',
  round: 1,
  prRound: 0,
  state: 'succeeded',
  error: null,
  findings: [],
  usage: { costUsd: 0.5 },
  startedAt: '2026-01-01T00:00:00.000Z',
  finishedAt: '2026-01-01T00:01:00.000Z',
  ...over,
});

export const eventStream = (events: object[], end = true): string =>
  `${events.map((e, i) => `id: ${i + 1}\ndata: ${JSON.stringify({ seq: i + 1, ...e })}\n\n`).join('')}${end ? 'event: end\ndata: {}\n\n' : ''}`;

export interface Fake {
  url: string;
  data: FakeData;
  requests: Recorded[];
  close(): Promise<void>;
}

export async function startFake(): Promise<Fake> {
  const data: FakeData = {
    live: [],
    finished: [],
    details: {},
    events: {},
    status: {},
    repoChecks: {},
    runLogs: {},
    failures: {},
  };
  const requests: Recorded[] = [];
  const json = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    requests.push({ path: `${url.pathname}${url.search}`, headers: req.headers });
    const forced = data.status[url.pathname];
    if (forced) return json(res, forced, { error: `forced ${forced}` });
    if (url.pathname === '/api/config') return json(res, 200, { publicUrl: 'https://dash.example/' });
    if (url.pathname === '/api/tasks/live') return json(res, 200, data.live);
    if (url.pathname === '/api/tasks/finished') {
      const repo = url.searchParams.get('repo');
      const q = url.searchParams.get('q')?.toLowerCase();
      const offset = Number(url.searchParams.get('offset'));
      const limit = Number(url.searchParams.get('limit'));
      const all = data.finished.filter(
        (t) =>
          (!repo || t.repo === repo) &&
          (!q || t.title.toLowerCase().includes(q) || t.issueKey.toLowerCase().includes(q)),
      );
      return json(res, 200, { tasks: all.slice(offset, offset + limit), done: 0, cancelled: 0, total: all.length });
    }
    const rc = /^\/api\/repositories\/([^/]+)\/([^/]+)\/checks$/.exec(url.pathname);
    if (rc) {
      const d = data.repoChecks[`${rc[1]}/${rc[2]}`];
      return d ? json(res, 200, d) : json(res, 404, { error: 'Repository not found.' });
    }
    const rl = /^\/api\/runs\/([^/]+)\/log$/.exec(url.pathname);
    if (rl) {
      const d = data.runLogs[rl[1] as string];
      return d ? json(res, 200, d) : json(res, 404, { error: 'Run not found.' });
    }
    const tf = /^\/api\/tasks\/(\d+)\/failure$/.exec(url.pathname);
    if (tf) {
      const d = data.failures[Number(tf[1])];
      return d ? json(res, 200, d) : json(res, 404, { error: 'Task not found.' });
    }
    const t = /^\/api\/tasks\/(\d+)$/.exec(url.pathname);
    if (t) {
      const d = data.details[Number(t[1])];
      return d ? json(res, 200, d) : json(res, 404, { error: 'Task not found.' });
    }
    const ev = /^\/api\/runs\/([^/]+)\/events$/.exec(url.pathname);
    if (ev) {
      const e = data.events[ev[1] as string];
      if (!e) return json(res, 404, { error: 'Run not found.' });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(e.text);
      if (!e.hang) res.end();
      return;
    }
    if (url.pathname === '/api/runners') {
      return json(res, 200, [{ name: 'local', type: 'docker', state: 'online', busy: 1, slots: 2, lastSeenAt: null }]);
    }
    if (url.pathname === '/api/repositories') {
      return json(res, 200, [
        {
          repo: 'acme/app',
          auth: 'personal',
          checks: [{ title: 'Token', status: 'fail' }],
          lastPollAt: null,
          lastPollError: null,
        },
      ]);
    }
    if (url.pathname === '/api/reports/flow') {
      return json(res, 200, {
        from: 'a',
        to: 'b',
        leadTime: { stats: { count: 3, medianMs: 7200000 }, openPrs: 2, closedUnmerged: 1 },
        cost: { spendUsd: 12.5 },
        specReview: { waitingNow: 1 },
      });
    }
    json(res, 404, { error: 'No route.' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    data,
    requests,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

export async function connect(factoryUrl: string, token: string | null = null): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcp(new FactoryClient(factoryUrl, token ? `Bearer ${token}` : null)).connect(b);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(a);
  return client;
}

export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { type: string; text?: string; uri?: string }[];
    structuredContent?: Record<string, Loose>;
  };
  const text = res.content
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n');
  return { ...res, text };
}
