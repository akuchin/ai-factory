import type { FastifyReply, FastifyRequest } from 'fastify';

export function sse(reply: FastifyReply, req: FastifyRequest) {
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
