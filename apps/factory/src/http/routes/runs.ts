import type { FastifyInstance } from 'fastify';
import { badBody } from '../bodies';
import { RunsParams, RunsQuery } from '../queries';
import { sse } from '../sse';
import { parseEvents } from '../../events/log';
import { readRunLog } from '../../events/run-log-store';
import { errorMessage, log } from '../../util';
import { viewableRun } from '../viewable-run';
import type { RouteContext } from './context';

const STORE_RETRY_MS = 5000;

export function register(
  app: FastifyInstance,
  ctx: Pick<RouteContext, 'store' | 'holder' | 'changes' | 'objects'>,
): void {
  const { store, changes, objects } = ctx;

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
    let finished = false;
    let lastSent = after;
    let next = after + 1;
    let storeAfter = 0;
    const send = (text: string) => {
      for (const e of parseEvents(text.split('\n'))) {
        if (e.seq <= lastSent) continue;
        lastSent = e.seq;
        stream.send(e, { id: e.seq });
        if (e.type === 'run.finished') finished = true;
      }
    };
    const pump = async () => {
      let read = false;
      while (!finished) {
        const page = await store.runLogs.read(run.id, next);
        if (!page.length) break;
        read = true;
        for (const chunk of page) {
          send(chunk.events);
          next = chunk.lastSeq + 1;
        }
      }
      if (read || finished || Date.now() < storeAfter) return;
      const status = await store.runLogs.status(run.id);
      if (status.chunks || !status.final) return;
      const text = await readRunLog(store, objects, run).catch((err) => {
        log('http', `cannot read the object store: ${errorMessage(err)}`);
        return null;
      });
      if (text === null) {
        storeAfter = Date.now() + STORE_RETRY_MS;
        return;
      }
      send(text);
      finished = true;
    };
    await pump().catch((err) => {
      log('http', `live log error: ${errorMessage(err)}`);
      stream.end();
    });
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
