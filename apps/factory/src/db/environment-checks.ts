import type pg from 'pg';
import { type EnvironmentCheckReport, type Finding, type RepoCheck, shortSha } from '@ai-factory/shared';
import type { Changes } from './changes';

export interface BaselineCheck {
  repo: string;
  baseSha: string;
  passed: boolean;
  findings: Finding[];
  logTail: string[];
  seconds: number;
  checkedAt: Date;
}

interface BaselineRow {
  repo: string;
  base_sha: string;
  passed: boolean;
  findings: Finding[];
  log_tail: string[];
  seconds: number;
  checked_at: Date;
}

export class EnvironmentCheckRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly changes: Changes,
  ) {}

  async startEnvironmentCheck(repo: string, report: EnvironmentCheckReport): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `insert into environment_checks (repo, state, report, started_at) values ($1, 'running', $2, $3)
       on conflict (repo) do update set state = 'running', report = excluded.report,
         started_at = excluded.started_at, finished_at = null
       where environment_checks.state <> 'running'`,
      [repo, JSON.stringify(report), report.startedAt],
    );
    if (!rowCount) return false;
    await this.changes.notify('repositories');
    return true;
  }

  async finishEnvironmentCheck(repo: string, report: EnvironmentCheckReport): Promise<void> {
    await this.pool.query(`update environment_checks set state = $2, report = $3, finished_at = $4 where repo = $1`, [
      repo,
      report.state,
      JSON.stringify(report),
      report.finishedAt,
    ]);
    await this.changes.notify('repositories');
  }

  async getEnvironmentCheck(repo: string): Promise<EnvironmentCheckReport | null> {
    const { rows } = await this.pool.query<{ report: EnvironmentCheckReport }>(
      'select report from environment_checks where repo = $1',
      [repo],
    );
    return rows[0]?.report ?? null;
  }

  async listEnvironmentChecks(): Promise<Map<string, EnvironmentCheckReport>> {
    const { rows } = await this.pool.query<{ repo: string; report: EnvironmentCheckReport }>(
      'select repo, report from environment_checks',
    );
    return new Map(rows.map((r) => [r.repo, r.report]));
  }

  async setBaselineCheck(row: BaselineCheck): Promise<void> {
    await this.pool.query(
      `insert into baseline_checks (repo, base_sha, passed, findings, log_tail, seconds, checked_at)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (repo, base_sha) do update set passed = excluded.passed, findings = excluded.findings,
         log_tail = excluded.log_tail, seconds = excluded.seconds, checked_at = excluded.checked_at`,
      [
        row.repo,
        row.baseSha,
        row.passed,
        JSON.stringify(row.findings),
        JSON.stringify(row.logTail),
        row.seconds,
        row.checkedAt,
      ],
    );
    await this.changes.notify('repositories');
  }

  async getBaselineCheck(repo: string, sha: string): Promise<BaselineCheck | null> {
    const { rows } = await this.pool.query<BaselineRow>(
      'select * from baseline_checks where repo = $1 and base_sha = $2',
      [repo, sha],
    );
    const r = rows[0];
    return r
      ? {
          repo: r.repo,
          baseSha: r.base_sha,
          passed: r.passed,
          findings: r.findings,
          logTail: r.log_tail,
          seconds: r.seconds,
          checkedAt: r.checked_at,
        }
      : null;
  }
}

const BRANCH_NAME = { default: 'the default branch', bootstrap: 'the bootstrap branch' } as const;
const TITLE = 'The environment works';

export function environmentCheckOf(report: EnvironmentCheckReport | null): RepoCheck {
  const base = { id: 'environment', title: TITLE } as const;
  if (!report) return { ...base, status: 'unknown', detail: 'Not checked. An admin can use Check environment.' };
  const when = report.finishedAt ?? report.startedAt;
  const branch = BRANCH_NAME[report.branch];
  if (report.state === 'running') return { ...base, status: 'unknown', detail: `Running since ${report.startedAt}.` };
  if (report.state === 'passed') {
    const sha = report.sha ? ` at ${shortSha(report.sha)}` : '';
    return { ...base, status: 'ok', detail: `Passed on ${branch}${sha}, ${when}.` };
  }
  const failed = report.steps.find((s) => s.status === 'fail');
  const why = report.error ?? (failed ? `${STEP_TITLE[failed.id]} failed.` : 'The run failed.');
  return { ...base, status: 'fail', detail: `Failed on ${branch}, ${when}. ${why}` };
}

const STEP_TITLE = {
  runner: 'The wait for a runner',
  workspace: 'The start of the container',
  repository: 'The checkout of the repository',
  prepare: 'The prepare script',
  check: 'The check',
} as const;
