import { existsSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { RunEvent } from '@ai-factory/shared';
import { can } from '../access';
import { requestUser } from '../auth';
import { badBody } from '../bodies';
import { parseUuid } from '../params';
import { RunsParams, RunsQuery } from '../queries';
import { sse } from '../sse';
import { LogTail, parseEvents } from '../../events/log';
import { errorMessage, log } from '../../util';
import type { RouteContext } from './context';

export function register(
  app: FastifyInstance,
  ctx: Pick<RouteContext, 'store' | 'holder' | 'changes' | 'runLogs'>,
): void {
  const { store, holder, changes, runLogs } = ctx;

  app.get('/api/runs/:runId/events', async (req, reply) => {
    const params = RunsParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const query = RunsQuery.safeParse(req.query);
    if (!query.success) return badBody(reply, query.error);
    const runId = parseUuid(params.data.runId);
    if (runId === null) return reply.code(400).send({ error: 'The run ID must be a UUID.' });
    const run = await store.getRun(runId);
    const task = run && (await store.getTask(run.taskId));
    if (!run || !task || !can(requestUser(req), 'view', task.repo, holder.current())) {
      return reply.code(404).send({ error: 'Run not found.' });
    }
    const header = req.headers['last-event-id'];
    const after = Number((Array.isArray(header) ? header[0] : header) ?? query.data.after ?? 0) || 0;

    const stream = sse(reply, req);
    const tail = new LogTail(run.logPath);
    let finished = false;
    let lastSent = after;
    let sawFile = false;
    let askedStore = false;
    const send = (events: RunEvent[]) => {
      for (const e of events) {
        if (e.seq <= lastSent) continue;
        lastSent = e.seq;
        stream.send(e, { id: e.seq });
        if (e.type === 'run.finished') finished = true;
      }
    };
    const fromStore = async () => {
      const text = await runLogs.read(run.taskId, run.id);
      if (text === null) return false;
      send(parseEvents(text.split('\n')));
      return true;
    };
    const pump = async () => {
      const events = await tail.read();
      const exists = existsSync(run.logPath);
      if (exists || events.length) sawFile = true;
      send(events);
      if (exists || finished) return;
      if (sawFile) {
        await fromStore();
        finished = true;
      } else if (!askedStore) {
        askedStore = true;
        finished = await fromStore().catch((err) => {
          log('http', `cannot read the run log store: ${errorMessage(err)}`);
          return false;
        });
      }
    };
    await pump();
    if (finished) {
      stream.send({}, { event: 'end' });
      return stream.end();
    }
    if (stream.closed) return;
    let ticks = 0;
    let inFlight = false;
    const timer = setInterval(() => {
      if (stream.closed) return clearInterval(timer);
      if (inFlight) return;
      inFlight = true;
      pump()
        .then(() => {
          if (finished) {
            stream.send({}, { event: 'end' });
            stream.end();
            clearInterval(timer);
          } else if (++ticks % 50 === 0) {
            stream.comment('keep-alive');
          }
        })
        .catch((err) => {
          log('http', `live log error: ${errorMessage(err)}`);
          clearInterval(timer);
          stream.end();
        })
        .finally(() => (inFlight = false));
    }, 300);
    stream.onClose(() => clearInterval(timer));
  });

  app.get('/api/stream', async (req, reply) => {
    const stream = sse(reply, req);
    const unsubscribe = changes.subscribe((m) => stream.send(m));
    const keepAlive = setInterval(() => stream.comment('keep-alive'), 15000);
    stream.onClose(() => {
      unsubscribe();
      clearInterval(keepAlive);
    });
  });
}
