import { existsSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { RunEvent } from '@ai-factory/shared';
import { badBody } from '../bodies';
import { RunsParams, RunsQuery } from '../queries';
import { sse } from '../sse';
import { LogTail, parseEvents } from '../../events/log';
import { readStoredLog } from '../../events/run-log-store';
import { errorMessage, log } from '../../util';
import { viewableRun } from '../viewable-run';
import type { RouteContext } from './context';

export function register(
  app: FastifyInstance,
  ctx: Pick<RouteContext, 'store' | 'holder' | 'changes' | 'objects'>,
): void {
  const { changes, objects } = ctx;

  app.get('/api/runs/:runId/events', async (req, reply) => {
    const params = RunsParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const query = RunsQuery.safeParse(req.query);
    if (!query.success) return badBody(reply, query.error);
    const run = await viewableRun(ctx, params.data.runId, req, reply);
    if (!run) return reply;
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
      const text = await readStoredLog(objects, run.taskId, run.id);
      if (text === null) return false;
      const events = parseEvents(text.split('\n'));
      send(events);
      return events.some((e) => e.type === 'run.finished');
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
        const stored = await fromStore().catch((err) => {
          log('http', `cannot read the object store: ${errorMessage(err)}`);
          return false;
        });
        finished ||= stored;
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
