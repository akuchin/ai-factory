import type { FastifyInstance } from 'fastify';
import type { RunEvent } from '@ai-factory/shared';
import { can } from '../access';
import { requestUser } from '../auth';
import { parseUuid } from '../params';
import { sse } from '../sse';
import { LogTail } from '../../events/log';
import { errorMessage, log } from '../../util';
import type { RouteContext } from './context';

export function register(app: FastifyInstance, ctx: Pick<RouteContext, 'store' | 'holder' | 'changes'>): void {
  const { store, holder, changes } = ctx;

  /** Reconnects send Last-Event-ID, and the stream continues after that event. */
  app.get('/api/runs/:runId/events', async (req, reply) => {
    const runId = parseUuid((req.params as { runId?: string }).runId);
    if (runId === null) return reply.code(400).send({ error: 'The run ID must be a UUID.' });
    const run = await store.getRun(runId);
    const task = run && (await store.getTask(run.taskId));
    if (!run || !task || !can(requestUser(req), 'view', task.repo, holder.current())) {
      return reply.code(404).send({ error: 'Run not found.' });
    }
    const header = req.headers['last-event-id'];
    const after =
      Number((Array.isArray(header) ? header[0] : header) ?? (req.query as { after?: string }).after ?? 0) || 0;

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

  /** The dashboard reloads the lists after each message. */
  app.get('/api/stream', async (req, reply) => {
    const stream = sse(reply, req);
    stream.send({ type: 'tasks' });
    const unsubscribe = changes.subscribe((m) => stream.send(m));
    const keepAlive = setInterval(() => stream.comment('keep-alive'), 15000);
    stream.onClose(() => {
      unsubscribe();
      clearInterval(keepAlive);
    });
  });
}
