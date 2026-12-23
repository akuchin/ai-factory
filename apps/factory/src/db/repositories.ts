import type pg from 'pg';
import type { EnvironmentCheckReport, OnboardingReport, RepoCheck, RepositoryDto } from '@ai-factory/shared';
import { iso } from '../util';
import { transaction } from './sql';
import { environmentCheckOf } from './environment-checks';
import type { Changes } from './changes';

export interface RepositoryRow {
  repo: string;
  label: string;
  auth: string;
  checks: RepoCheck[];
  checked_at: Date | null;
  last_poll_at: Date | null;
  last_poll_error: string | null;
}

export class RepositoryRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly changes: Changes,
  ) {}

  async syncRepositories(repos: { repo: string; label: string; auth: string }[]): Promise<void> {
    await transaction(this.pool, async (client) => {
      for (const r of repos) {
        await client.query(
          `insert into repositories (repo, label, auth) values ($1, $2, $3)
           on conflict (repo) do update set label = excluded.label, auth = excluded.auth`,
          [r.repo, r.label, r.auth],
        );
      }
      await client.query('delete from repositories where not (repo = any($1))', [repos.map((r) => r.repo)]);
    });
    await this.changes.notify('repositories');
  }

  async setRepoPoll(repo: string, error: string | null): Promise<void> {
    await this.pool.query('update repositories set last_poll_at = now(), last_poll_error = $2 where repo = $1', [
      repo,
      error,
    ]);
    await this.changes.notify('repositories');
  }

  async setRepoChecks(repo: string, checks: RepoCheck[]): Promise<void> {
    await this.pool.query('update repositories set checks = $2, checked_at = now() where repo = $1', [
      repo,
      JSON.stringify(checks),
    ]);
    await this.changes.notify('repositories');
  }

  async listRepositories(): Promise<Omit<RepositoryDto, 'authPresent' | 'runsOn' | 'runners'>[]> {
    type Row = RepositoryRow & {
      env_report: EnvironmentCheckReport | null;
      onboarding_report: OnboardingReport | null;
    };
    const { rows } = await this.pool.query<Row>(
      `select r.*, e.report as env_report, o.report as onboarding_report from repositories r
       left join environment_checks e on e.repo = r.repo
       left join onboarding_runs o on o.repo = r.repo order by r.repo`,
    );
    return rows.map((r) => ({
      repo: r.repo,
      label: r.label,
      auth: r.auth,
      checks: [...r.checks.filter((c) => c.id !== 'environment'), environmentCheckOf(r.env_report)],
      environmentCheck: r.env_report,
      onboarding: r.onboarding_report,
      checkedAt: iso(r.checked_at),
      lastPollAt: iso(r.last_poll_at),
      lastPollError: r.last_poll_error,
    }));
  }
}
