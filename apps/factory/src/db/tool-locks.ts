import type pg from 'pg';
import type { ToolLock, ToolPlatforms } from '../runner/types';

export interface StoredToolLock extends ToolLock {
  id: number;
  lockedBy: string;
  lockedAt: Date;
  replacedAt: Date | null;
}

export interface ToolPair {
  tool: string;
  request: string;
}

interface Row {
  id: number;
  tool: string;
  request: string;
  version: string;
  backend: string;
  platforms: ToolPlatforms;
  options: Record<string, unknown> | null;
  locked_by: string;
  locked_at: Date;
  replaced_at: Date | null;
}

const toLock = (r: Row): StoredToolLock => ({
  id: r.id,
  tool: r.tool,
  request: r.request,
  version: r.version,
  backend: r.backend,
  platforms: r.platforms,
  options: r.options,
  lockedBy: r.locked_by,
  lockedAt: r.locked_at,
  replacedAt: r.replaced_at,
});

const INSERT = `insert into tool_locks (tool, request, version, backend, platforms, options, locked_by)
  values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)`;

const values = (l: ToolLock, lockedBy: string) => [
  l.tool,
  l.request,
  l.version,
  l.backend,
  JSON.stringify(l.platforms),
  l.options ? JSON.stringify(l.options) : null,
  lockedBy,
];

export class ToolLockRepository {
  constructor(private readonly pool: pg.Pool) {}

  async currentToolLocks(pairs: ToolPair[]): Promise<StoredToolLock[]> {
    if (pairs.length === 0) return [];
    const { rows } = await this.pool.query<Row>(
      `select * from tool_locks
       where replaced_at is null
         and (tool, request) in (select * from unnest($1::text[], $2::text[]))
       order by tool, request`,
      [pairs.map((p) => p.tool), pairs.map((p) => p.request)],
    );
    return rows.map(toLock);
  }

  async insertToolLocks(locks: ToolLock[], lockedBy: string): Promise<void> {
    for (const l of locks) {
      await this.pool.query(
        `${INSERT} on conflict (tool, request) where replaced_at is null do nothing`,
        values(l, lockedBy),
      );
    }
  }

  async replaceToolLock(lock: ToolLock, lockedBy: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(
        'update tool_locks set replaced_at = now() where tool = $1 and request = $2 and replaced_at is null',
        [lock.tool, lock.request],
      );
      await client.query(INSERT, values(lock, lockedBy));
      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      throw err;
    } finally {
      client.release();
    }
  }

  async listToolLocks(): Promise<StoredToolLock[]> {
    const { rows } = await this.pool.query<Row>('select * from tool_locks order by tool, request, id');
    return rows.map(toLock);
  }
}
