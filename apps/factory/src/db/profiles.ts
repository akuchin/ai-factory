import type pg from 'pg';
import type { Owner } from './api-tokens';

export interface ProfileRow {
  provider_id: string;
  sub: string;
  user_name: string;
  email: string | null;
  roles: string[];
}

export interface Profile {
  email: string | null;
  repos: string[];
}

export interface Subscriber {
  providerId: string;
  sub: string;
  userName: string;
  email: string | null;
  roles: string[];
}

export interface SavedProfile {
  userName: string;
  email: string | null;
  roles: string[];
  repos: string[];
}

export class ProfileRepository {
  constructor(private readonly pool: pg.Pool) {}

  async get(owner: Owner): Promise<Profile | null> {
    const { rows } = await this.pool.query<{ email: string | null; repos: string[] }>(
      `select p.email,
         coalesce(array(select s.repo from profile_subscriptions s
                        where s.provider_id = p.provider_id and s.sub = p.sub order by s.repo), '{}') as repos
       from profiles p where p.provider_id = $1 and p.sub = $2`,
      [owner.providerId, owner.sub],
    );
    return rows[0] ?? null;
  }

  async save(owner: Owner, p: SavedProfile): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(
        `insert into profiles (provider_id, sub, user_name, email, roles, updated_at)
         values ($1, $2, $3, $4, $5::jsonb, now())
         on conflict (provider_id, sub) do update
           set user_name = excluded.user_name, email = excluded.email, roles = excluded.roles, updated_at = now()`,
        [owner.providerId, owner.sub, p.userName, p.email, JSON.stringify(p.roles)],
      );
      await client.query('delete from profile_subscriptions where provider_id = $1 and sub = $2 and repo <> all($3)', [
        owner.providerId,
        owner.sub,
        p.repos,
      ]);
      await client.query(
        `insert into profile_subscriptions (provider_id, sub, repo)
         select $1, $2, r from unnest($3::text[]) as r on conflict do nothing`,
        [owner.providerId, owner.sub, p.repos],
      );
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async subscribe(owner: Owner, userName: string, roles: string[], repo: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(
        `insert into profiles (provider_id, sub, user_name, email, roles, updated_at)
         values ($1, $2, $3, null, $4::jsonb, now())
         on conflict (provider_id, sub) do update
           set user_name = excluded.user_name, roles = excluded.roles, updated_at = now()`,
        [owner.providerId, owner.sub, userName, JSON.stringify(roles)],
      );
      await client.query(
        'insert into profile_subscriptions (provider_id, sub, repo) values ($1, $2, $3) on conflict do nothing',
        [owner.providerId, owner.sub, repo],
      );
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async unsubscribe(owner: Owner, repo: string): Promise<void> {
    await this.pool.query('delete from profile_subscriptions where provider_id = $1 and sub = $2 and repo = $3', [
      owner.providerId,
      owner.sub,
      repo,
    ]);
  }

  async updateOwner(owner: Owner, userName: string, roles: string[]): Promise<void> {
    await this.pool.query(
      'update profiles set user_name = $3, roles = $4::jsonb, updated_at = now() where provider_id = $1 and sub = $2',
      [owner.providerId, owner.sub, userName, JSON.stringify(roles)],
    );
  }

  async subscribersOf(repo: string): Promise<Subscriber[]> {
    const { rows } = await this.pool.query<ProfileRow>(
      `select p.* from profiles p
       join profile_subscriptions s on s.provider_id = p.provider_id and s.sub = p.sub
       where s.repo = $1 order by p.provider_id, p.sub`,
      [repo],
    );
    return rows.map((r) => ({
      providerId: r.provider_id,
      sub: r.sub,
      userName: r.user_name,
      email: r.email,
      roles: r.roles,
    }));
  }
}
