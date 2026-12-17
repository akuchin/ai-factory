import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ConfigHolder } from '../config-holder';
import type { StoredToolLock, ToolLockRepository } from '../db/tool-locks';
import type { Runner } from '../runner/types';
import { can, type User } from './access';
import { toToolLockDto } from './dto';
import { parseId } from './params';
import { IdParams } from './queries';

const isFloating = (l: StoredToolLock) => l.request !== l.version;
const isCurrent = (l: StoredToolLock) => l.replacedAt === null;
const UNIQUE_VIOLATION = '23505';

export function registerToolLockRoutes(
  app: FastifyInstance,
  deps: {
    holder: ConfigHolder;
    toolLocks: Pick<ToolLockRepository, 'listToolLocks' | 'replaceToolLock'>;
    runner: Pick<Runner, 'lockTools'>;
    requestUser: (req: FastifyRequest) => User;
  },
) {
  const { holder, toolLocks, runner, requestUser } = deps;
  const admin = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (can(requestUser(req), 'admin', null, holder.current())) return true;
    void reply.code(403).send({ error: 'Only an admin can re-lock the tools.' });
    return false;
  };
  const list = async () => (await toolLocks.listToolLocks()).map(toToolLockDto);

  async function relock(rows: StoredToolLock[], userName: string) {
    const requested: Record<string, string> = {};
    for (const r of rows) requested[r.tool] = r.request;
    const locks = await runner.lockTools(holder.current().toolcache.image, requested, { bump: true });
    const missing: string[] = [];
    const found = [];
    for (const r of rows) {
      const lock = locks.find((l) => l.tool === r.tool && l.request === r.request);
      if (lock) found.push(lock);
      else missing.push(`${r.tool} ${r.request}`);
    }
    for (const lock of found) await toolLocks.replaceToolLock(lock, userName);
    if (missing.length > 0) throw new Error(`mise gave no lock for: ${missing.join(', ')}.`);
  }

  async function run(rows: StoredToolLock[], userName: string, reply: FastifyReply) {
    try {
      await relock(rows, userName);
    } catch (err) {
      const e = err as { code?: string; message?: string };
      if (e.code === UNIQUE_VIOLATION)
        return reply.code(409).send({ error: 'Another re-lock of this tool changed the lock first.' });
      return reply.code(502).send({ error: e.message ?? String(err) });
    }
    return list();
  }

  app.get('/api/tool-locks', async () => list());

  app.post('/api/tool-locks/relock-floating', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const rows = (await toolLocks.listToolLocks()).filter((l) => isCurrent(l) && isFloating(l));
    if (rows.length === 0) return list();
    return run(rows, requestUser(req).name, reply);
  });

  app.post('/api/tool-locks/:id/relock', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const id = parseId(IdParams.safeParse(req.params).data?.id);
    const row = id === null ? undefined : (await toolLocks.listToolLocks()).find((l) => l.id === id);
    if (!row) return reply.code(404).send({ error: 'No such lock.' });
    if (!isCurrent(row)) return reply.code(409).send({ error: 'This lock is already replaced.' });
    if (!isFloating(row)) return reply.code(400).send({ error: 'This lock has an exact version. Nothing to re-lock.' });
    return run([row], requestUser(req).name, reply);
  });
}
