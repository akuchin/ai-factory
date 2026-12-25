import type pg from 'pg';
import type { PrRoute, TaskState, SpecApprovalKind, TrackerKind } from '@ai-factory/shared';
import type { CodeRunFact, FactTask, PrRoundFact, StateLogRow } from '../domain/report-facts';
import { totalCostSql } from './cost';
import { firstRow } from './sql';
import type { Changes } from './changes';

export class ReportRepository {
  constructor(
    private readonly pool: pg.Pool,
    readonly _changes: Changes,
  ) {}

  async flowFacts(
    repos: string[] | null,
    from: Date,
    to: Date,
  ): Promise<{
    tasks: FactTask[];
    log: StateLogRow[];
    logSince: Date | null;
    openPrs: number;
    spendUsd: number;
    codeRuns: CodeRunFact[];
    prRounds: PrRoundFact[];
  }> {
    const { rows } = await this.pool.query<{
      id: number;
      repo: string;
      tracker: TrackerKind;
      issue_key: string;
      issue_number: number | null;
      title: string;
      state: TaskState;
      created_at: Date;
      labeled_at: Date | null;
      pr_number: number | null;
      pr_url: string | null;
      pr_merged_at: Date | null;
      pr_closed_at: Date | null;
      pr_round: number;
      approved_spec_by: SpecApprovalKind | null;
      cost_usd: number;
    }>(
      `select t.id, t.repo, t.tracker, t.issue_key, t.issue_number, t.title, t.state, t.created_at, t.labeled_at,
         t.pr_number, t.pr_url, t.pr_merged_at, t.pr_closed_at, t.pr_round, t.approved_spec_by,
         ${totalCostSql('t')} as cost_usd
       from tasks t
       where ($1::text[] is null or t.repo = any($1)) and t.kind <> 'story'
         and (t.state = 'spec_review'
           or t.pr_merged_at between $2 and $3
           or t.pr_closed_at between $2 and $3
           or exists (select 1 from task_state_log l where l.task_id = t.id and l.at between $2 and $3))
       order by t.id`,
      [repos, from, to],
    );
    const tasks: FactTask[] = rows.map((r) => ({
      id: r.id,
      repo: r.repo,
      tracker: r.tracker,
      issueKey: r.issue_key,
      issueNumber: r.issue_number,
      title: r.title,
      state: r.state,
      createdAt: r.created_at,
      labeledAt: r.labeled_at,
      prNumber: r.pr_number,
      prUrl: r.pr_url,
      prMergedAt: r.pr_merged_at,
      prClosedAt: r.pr_closed_at,
      prRound: r.pr_round,
      specApprovedBy: r.approved_spec_by,
      costUsd: r.cost_usd,
    }));
    const ids = tasks.map((t) => t.id);
    const log = await this.pool.query<{ task_id: number; state: TaskState; step: string | null; at: Date }>(
      'select task_id, state, step, at from task_state_log where task_id = any($1) order by task_id, id',
      [ids],
    );
    const since = await this.pool.query<{ at: Date | null }>('select min(at) as at from task_state_log');
    const open = await this.pool.query<{ n: number }>(
      `select count(*)::int as n from tasks
       where ($1::text[] is null or repo = any($1)) and state = 'pr_ready' and pr_number is not null
         and pr_merged_at is null and pr_closed_at is null`,
      [repos],
    );
    const spend = await this.pool.query<{ usd: number }>(
      `select coalesce(sum(r.cost_usd), 0)::float8 as usd from runs r join tasks t on t.id = r.task_id
       where ($1::text[] is null or t.repo = any($1)) and r.started_at between $2 and $3`,
      [repos, from, to],
    );
    const mergedIds = tasks.filter((t) => t.prMergedAt && t.prMergedAt >= from && t.prMergedAt <= to).map((t) => t.id);
    const codeRuns = await this.pool.query<{
      task_id: number;
      pr_round: number;
      round: number;
      check_blocking: boolean;
    }>(
      `select coalesce(s.epic_id, s.id) as task_id, r.pr_round, r.round,
         exists (select 1 from jsonb_array_elements(r.findings) f
           where f->>'source' = 'check' and f->>'severity' = 'blocking') as check_blocking
       from runs r join tasks s on s.id = r.task_id
       where r.role = 'code' and r.kind <> 'baseline' and coalesce(s.epic_id, s.id) = any($1)
       order by task_id, r.pr_round, r.round, r.started_at`,
      [mergedIds],
    );
    const prRounds = await this.pool.query<{
      task_id: number;
      route: PrRoute | null;
      sync_result: PrRoundFact['syncResult'];
      sync_check_passed: boolean | null;
    }>(
      `select p.task_id, p.route, p.sync->>'result' as sync_result,
         (p.sync->'check'->>'passed')::boolean as sync_check_passed
       from pr_rounds p join tasks t on t.id = p.task_id
       where ($1::text[] is null or t.repo = any($1)) and t.kind <> 'story' and p.created_at between $2 and $3
       order by p.task_id, p.pr_round`,
      [repos, from, to],
    );
    return {
      tasks,
      log: log.rows.map((r) => ({ taskId: r.task_id, state: r.state, step: r.step, at: r.at })),
      logSince: since.rows[0]?.at ?? null,
      openPrs: firstRow(open.rows, 'Count of open PRs').n,
      spendUsd: firstRow(spend.rows, 'Spend of the period').usd,
      codeRuns: codeRuns.rows.map((r) => ({
        taskId: r.task_id,
        prRound: r.pr_round,
        round: r.round,
        checkBlocking: r.check_blocking,
      })),
      prRounds: prRounds.rows.map((r) => ({
        taskId: r.task_id,
        route: r.route,
        syncResult: r.sync_result,
        syncCheckPassed: r.sync_check_passed,
      })),
    };
  }
}
