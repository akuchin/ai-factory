import { existsSync } from 'node:fs';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { Client } from '@temporalio/client';
import pg from 'pg';
import {
  RETRYABLE_STATES,
  STOPPABLE_STATES,
  TASK_STATE_INFO,
  type RunEvent,
  type StreamMessage,
  type TaskDetailDto,
  type TaskStateDto,
  type UiConfigDto,
} from '@ai-factory/shared';
import type { Config } from '../config';
import { CHANGES_CHANNEL, type Store } from '../db/store';
import { LogTail } from '../events/log';
import { retrySignal, stopSignal } from '../temporal/workflows';
import { errorMessage, log } from '../util';

export interface ServerDeps {
  config: Config;
  store: Store;
  temporal: Client;
  recheckRepositories: () => Promise<void>;
}

/** Holds one LISTEN connection and sends each change to all board streams. */
class ChangeHub {
  private readonly clients = new Set<(m: StreamMessage) => void>();
  private conn: pg.Client | null = null;

  constructor(private readonly url: string) {}

  async start(): Promise<void> {
    const conn = new pg.Client({ connectionString: this.url });
    conn.on('notification', (n) => {
      const type = n.payload as StreamMessage['type'];
      for (const c of this.clients) c({ type });
    });
    conn.on('error', (err) => {
      log('http', `LISTEN connection error: ${errorMessage(err)}. Reconnecting.`);
      this.conn = null;
      setTimeout(() => void this.start().catch(() => undefined), 2000);
    });
    await conn.connect();
    await conn.query(`listen ${CHANGES_CHANNEL}`);
    this.conn = conn;
  }

  subscribe(fn: (m: StreamMessage) => void): () => void {
    this.clients.add(fn);
    return () => this.clients.delete(fn);
  }

  async stop(): Promise<void> {
    await this.conn?.end().catch(() => undefined);
  }
}

function sse(reply: FastifyReply, req: FastifyRequest) {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  let closed = false;
  req.raw.on('close', () => (closed = true));
  return {
    get closed() {
      return closed;
    },
    send(data: unknown, opts: { id?: number; event?: string } = {}) {
      if (closed) return;
      let msg = '';
      if (opts.id !== undefined) msg += `id: ${opts.id}\n`;
      if (opts.event) msg += `event: ${opts.event}\n`;
      msg += `data: ${JSON.stringify(data)}\n\n`;
      res.write(msg);
    },
    comment(text: string) {
      if (!closed) res.write(`: ${text}\n\n`);
    },
    end() {
      if (!closed) res.end();
      closed = true;
    },
    onClose(fn: () => void) {
      req.raw.on('close', fn);
    },
  };
}

export async function startHttpServer(deps: ServerDeps) {
  const { config, store, temporal } = deps;
  const app = Fastify({ logger: false });
  const hub = new ChangeHub(config.databaseUrl);
  await hub.start();

  const taskId = (req: FastifyRequest) => Number((req.params as { id: string }).id);

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/config', async (): Promise<UiConfigDto> => ({
    publicUrl: config.publicUrl,
    temporalUiUrl: config.temporal.uiUrl,
    temporalNamespace: config.temporal.namespace,
  }));

  app.get('/api/tasks', async () => store.listTasks());

  app.get('/api/tasks/:id', async (req, reply) => {
    const task = await store.getTask(taskId(req));
    if (!task) return reply.code(404).send({ error: 'Task not found.' });
    const detail: TaskDetailDto = {
      ...task,
      runs: await store.listRuns(task.id),
      checkpointVersion: await store.checkpointVersion(task.id),
      spec: await store.latestSpec(task.id),
    };
    return detail;
  });

  /** The task state API. A status badge can use it later. */
  app.get('/api/tasks/:id/state', async (req, reply) => {
    const task = await store.getTask(taskId(req));
    if (!task) return reply.code(404).send({ error: 'Task not found.' });
    const dto: TaskStateDto = {
      id: task.id,
      repo: task.repo,
      issueNumber: task.issueNumber,
      state: task.state,
      label: TASK_STATE_INFO[task.state].label,
      step: task.step,
      updatedAt: task.updatedAt,
    };
    return dto;
  });

  app.post('/api/tasks/:id/stop', async (req, reply) => {
    const task = await store.getTask(taskId(req));
    if (!task) return reply.code(404).send({ error: 'Task not found.' });
    if (!STOPPABLE_STATES.includes(task.state)) {
      return reply.code(409).send({ error: `A task in the state "${task.state}" cannot stop.` });
    }
    await temporal.workflow.getHandle(task.workflowId).signal(stopSignal);
    return { ok: true };
  });

  app.post('/api/tasks/:id/retry', async (req, reply) => {
    const task = await store.getTask(taskId(req));
    if (!task) return reply.code(404).send({ error: 'Task not found.' });
    if (!RETRYABLE_STATES.includes(task.state)) {
      return reply.code(409).send({ error: `A task in the state "${task.state}" cannot retry.` });
    }
    await temporal.workflow.getHandle(task.workflowId).signal(retrySignal);
    return { ok: true };
  });

  /** The live log of one run. Reconnects send Last-Event-ID, and the stream continues after that event. */
  app.get('/api/runs/:runId/events', async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const run = await store.getRun(runId);
    if (!run) return reply.code(404).send({ error: 'Run not found.' });
    const header = req.headers['last-event-id'];
    const after = Number((Array.isArray(header) ? header[0] : header) ?? (req.query as { after?: string }).after ?? 0) || 0;

    const stream = sse(reply, req);
    const tail = new LogTail(run.logPath);
    let finished = false;
    const pump = async () => {
      const events: RunEvent[] = await tail.read();
      for (const e of events) {
        if (e.seq <= after) continue;
        stream.send(e, { id: e.seq });
        if (e.type === 'run.finished') finished = true;
      }
    };
    await pump();
    if (finished) {
      stream.send({}, { event: 'end' });
      return stream.end();
    }
    let ticks = 0;
    const timer = setInterval(() => {
      void pump().then(() => {
        if (finished) {
          stream.send({}, { event: 'end' });
          stream.end();
          clearInterval(timer);
        } else if (++ticks % 50 === 0) {
          stream.comment('keep-alive');
        }
      });
    }, 300);
    stream.onClose(() => clearInterval(timer));
  });

  /** Board changes. The dashboard reloads the lists after each message. */
  app.get('/api/stream', async (req, reply) => {
    const stream = sse(reply, req);
    stream.send({ type: 'tasks' });
    const unsubscribe = hub.subscribe((m) => stream.send(m));
    const keepAlive = setInterval(() => stream.comment('keep-alive'), 15000);
    stream.onClose(() => {
      unsubscribe();
      clearInterval(keepAlive);
    });
  });

  app.get('/api/runners', async () => store.listRunners(30));

  app.get('/api/repositories', async () => store.listRepositories(process.env));

  app.post('/api/repositories/recheck', async () => {
    await deps.recheckRepositories();
    return { ok: true };
  });

  if (existsSync(config.dashboardDir)) {
    await app.register(fastifyStatic, { root: config.dashboardDir, wildcard: false });
    // The dashboard is a single-page application. Unknown paths get index.html.
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found.' });
      return reply.sendFile('index.html');
    });
  } else {
    log('http', `No dashboard build in ${config.dashboardDir}. Only the API is available.`);
  }

  app.setErrorHandler((err, _req, reply) => {
    log('http', `error: ${errorMessage(err)}`);
    reply.code(500).send({ error: errorMessage(err) });
  });

  await app.listen({ host: config.listenHost, port: config.listenPort });
  log('http', `Dashboard on http://${config.listenHost}:${config.listenPort} (public URL ${config.publicUrl})`);
  return {
    async close() {
      await hub.stop();
      await app.close();
    },
  };
}
