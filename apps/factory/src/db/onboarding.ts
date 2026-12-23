import type pg from 'pg';
import type { EnvironmentCheckReport, OnboardingReport } from '@ai-factory/shared';
import type { Changes } from './changes';

export interface OnboardingWork {
  proposal: { files: Record<string, string>; report: string } | null;
  errors: string[];
  smoke: EnvironmentCheckReport | null;
}

export const EMPTY_WORK: OnboardingWork = { proposal: null, errors: [], smoke: null };

export class OnboardingRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly changes: Changes,
  ) {}

  async startOnboarding(repo: string, report: OnboardingReport): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `insert into onboarding_runs (repo, state, report, files, started_at) values ($1, 'running', $2, $3, $4)
       on conflict (repo) do update set state = 'running', report = excluded.report, files = excluded.files,
         started_at = excluded.started_at, finished_at = null
       where onboarding_runs.state <> 'running'`,
      [repo, JSON.stringify(report), JSON.stringify(EMPTY_WORK), report.startedAt],
    );
    if (!rowCount) return false;
    await this.changes.notify('repositories');
    return true;
  }

  async saveOnboarding(repo: string, report: OnboardingReport, work?: OnboardingWork): Promise<void> {
    await this.pool.query(
      `update onboarding_runs set state = $2, report = $3, finished_at = $4, files = coalesce($5, files)
       where repo = $1`,
      [repo, report.state, JSON.stringify(report), report.finishedAt, work ? JSON.stringify(work) : null],
    );
    await this.changes.notify('repositories');
  }

  async getOnboarding(repo: string): Promise<{ report: OnboardingReport; work: OnboardingWork } | null> {
    const { rows } = await this.pool.query<{ report: OnboardingReport; files: OnboardingWork }>(
      'select report, files from onboarding_runs where repo = $1',
      [repo],
    );
    return rows[0] ? { report: rows[0].report, work: rows[0].files } : null;
  }
}
