import type pg from 'pg';

export interface ApiTokenRow {
  id: string;
  provider_id: string;
  sub: string;
  user_name: string;
  name: string;
  prefix: string;
  secret_hash: string;
  repos: string[];
  roles: string[];
  created_at: Date;
  expires_at: Date | null;
  last_used_at: Date | null;
}

export interface Owner {
  providerId: string;
  sub: string;
}

export interface NewApiToken extends Owner {
  userName: string;
  name: string;
  prefix: string;
  secretHash: string;
  repos: string[];
  roles: string[];
  days: number | null;
}

export interface ApiTokenChange {
  name: string;
  repos: string[];
  userName: string;
  roles: string[];
}

export interface Regenerated {
  prefix: string;
  secretHash: string;
  days: number | null;
  repos: string[];
  userName: string;
  roles: string[];
}

export const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

const COLUMNS = '*';

export class ApiTokenRepository {
  constructor(private readonly pool: pg.Pool) {}

  async findByHash(secretHash: string): Promise<ApiTokenRow | null> {
    const { rows } = await this.pool.query<ApiTokenRow>(`select ${COLUMNS} from api_tokens where secret_hash = $1`, [
      secretHash,
    ]);
    return rows[0] ?? null;
  }

  async touch(id: string): Promise<void> {
    await this.pool.query(
      `update api_tokens set last_used_at = now()
       where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')`,
      [id],
    );
  }

  async listByOwner(owner: Owner): Promise<ApiTokenRow[]> {
    const { rows } = await this.pool.query<ApiTokenRow>(
      `select ${COLUMNS} from api_tokens where provider_id = $1 and sub = $2 order by created_at desc`,
      [owner.providerId, owner.sub],
    );
    return rows;
  }

  async countByOwner(owner: Owner): Promise<number> {
    const { rows } = await this.pool.query<{ n: string }>(
      'select count(*) as n from api_tokens where provider_id = $1 and sub = $2',
      [owner.providerId, owner.sub],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async create(id: string, t: NewApiToken): Promise<ApiTokenRow> {
    const { rows } = await this.pool.query<ApiTokenRow>(
      `insert into api_tokens (id, provider_id, sub, user_name, name, prefix, secret_hash, repos, roles, created_at, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, now(), case when $10::int is null then null else now() + make_interval(days => $10::int) end)
       returning ${COLUMNS}`,
      [id, t.providerId, t.sub, t.userName, t.name, t.prefix, t.secretHash, t.repos, JSON.stringify(t.roles), t.days],
    );
    return rows[0] as ApiTokenRow;
  }

  async regenerate(id: string, owner: Owner, r: Regenerated): Promise<ApiTokenRow | null> {
    const { rows } = await this.pool.query<ApiTokenRow>(
      `update api_tokens set prefix = $4, secret_hash = $5, expires_at = case when $6::int is null then null else now() + make_interval(days => $6::int) end,
         last_used_at = null, user_name = $7, roles = $8::jsonb, repos = $9
       where id = $1 and provider_id = $2 and sub = $3
       returning ${COLUMNS}`,
      [id, owner.providerId, owner.sub, r.prefix, r.secretHash, r.days, r.userName, JSON.stringify(r.roles), r.repos],
    );
    return rows[0] ?? null;
  }

  async update(id: string, owner: Owner, c: ApiTokenChange): Promise<ApiTokenRow | null> {
    const { rows } = await this.pool.query<ApiTokenRow>(
      `update api_tokens set name = $4, repos = $5, user_name = $6, roles = $7::jsonb
       where id = $1 and provider_id = $2 and sub = $3
       returning ${COLUMNS}`,
      [id, owner.providerId, owner.sub, c.name, c.repos, c.userName, JSON.stringify(c.roles)],
    );
    return rows[0] ?? null;
  }

  async get(id: string): Promise<ApiTokenRow | null> {
    const { rows } = await this.pool.query<ApiTokenRow>(`select ${COLUMNS} from api_tokens where id = $1`, [id]);
    return rows[0] ?? null;
  }

  async remove(id: string): Promise<boolean> {
    const { rowCount } = await this.pool.query('delete from api_tokens where id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }

  async listAll(filter: { user?: string; repo?: string }): Promise<ApiTokenRow[]> {
    const { rows } = await this.pool.query<ApiTokenRow>(
      `select ${COLUMNS} from api_tokens
       where ($1::text is null or user_name ilike '%' || $1 || '%' escape '\\')
         and ($2::text is null or $2 = any(repos))
       order by created_at desc`,
      [filter.user ? escapeLike(filter.user) : null, filter.repo || null],
    );
    return rows;
  }

  async updateOwner(owner: Owner, userName: string, roles: string[]): Promise<void> {
    await this.pool.query(
      'update api_tokens set user_name = $3, roles = $4::jsonb where provider_id = $1 and sub = $2',
      [owner.providerId, owner.sub, userName, JSON.stringify(roles)],
    );
  }
}
