import type pg from 'pg';
import type { RunnerDto, RunnerPowerState } from '@ai-factory/shared';
import { iso } from '../util';
import { transaction } from './sql';
import type { Changes } from './changes';

interface RunnerRow {
  name: string;
  type: string;
  host: string;
  slots: number;
  busy: number;
  last_seen_at: Date | null;
  power_state: RunnerPowerState | null;
  power_started_at: Date | null;
  power_stopped_at: Date | null;
  disk_free_percent: number | null;
  disk_low: boolean;
  online: boolean;
  active: { runId: string; taskId: number; step: string }[];
}

export class RunnerRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly changes: Changes,
  ) {}

  async syncRunners(
    runners: { name: string; type: string; host: string; slots: number; power: RunnerPowerState | null }[],
  ): Promise<void> {
    await transaction(this.pool, async (client) => {
      for (const r of runners) {
        await client.query(
          `insert into runners (name, type, host, slots, busy, last_seen_at, power_state)
           values ($1, $2, $3, $4, 0, now(), $5::text)
           on conflict (name) do update set type = excluded.type, host = excluded.host, slots = excluded.slots,
             busy = 0, last_seen_at = now(), power_state = excluded.power_state,
             disk_free_percent = null, disk_low = false,
             power_started_at = case when excluded.power_state is null then null else runners.power_started_at end,
             power_stopped_at = case when excluded.power_state is null then null else runners.power_stopped_at end`,
          [r.name, r.type, r.host, r.slots, r.power],
        );
      }
      await client.query('delete from runners where not (name = any($1))', [runners.map((r) => r.name)]);
    });
    await this.changes.notify('runners');
  }

  async setRunnerBusy(name: string, busy: number): Promise<void> {
    await this.pool.query('update runners set busy = $2, last_seen_at = now() where name = $1', [name, busy]);
    await this.changes.notify('runners');
  }

  async setRunnerPower(name: string, state: RunnerPowerState, at: Date): Promise<void> {
    await this.pool.query(
      `update runners set power_state = $2::text,
         power_started_at = case when $2::text = 'starting' then $3::timestamptz else power_started_at end,
         power_stopped_at = case when $2::text = 'stopped' then $3::timestamptz else power_stopped_at end
       where name = $1`,
      [name, state, at],
    );
    await this.changes.notify('runners');
  }

  async setHostDisk(host: string, disk: { freePercent: number | null; low: boolean }): Promise<void> {
    await this.pool.query(
      `update runners set disk_free_percent = $2, disk_low = $3 where host = $1 and type = 'docker'`,
      [host, disk.freePercent, disk.low],
    );
    await this.changes.notify('runners');
  }

  async touchRunners(names: string[]): Promise<void> {
    await this.pool.query('update runners set last_seen_at = now() where name = any($1)', [names]);
    await this.changes.notify('runners');
  }

  async listRunners(offlineAfterSeconds: number): Promise<Omit<RunnerDto, 'labels'>[]> {
    const { rows } = await this.pool.query<RunnerRow>(
      `select r.*, (r.last_seen_at > now() - make_interval(secs => $1)) as online,
         coalesce((select json_agg(json_build_object('runId', x.id, 'taskId', x.task_id, 'step', x.step))
                   from runs x where x.runner = r.name and x.state = 'running'), '[]') as active
       from runners r order by r.name`,
      [offlineAfterSeconds],
    );
    return rows.map((r) => ({
      name: r.name,
      type: r.type,
      host: r.host,
      slots: r.slots,
      busy: r.busy,
      state: r.online ? 'online' : 'offline',
      lastSeenAt: iso(r.last_seen_at),
      activeRuns: r.active,
      power: r.power_state
        ? { state: r.power_state, lastStartedAt: iso(r.power_started_at), lastStoppedAt: iso(r.power_stopped_at) }
        : null,
      disk: r.disk_free_percent === null ? null : { freePercent: Math.floor(r.disk_free_percent), low: r.disk_low },
    }));
  }
}
