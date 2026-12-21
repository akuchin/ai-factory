import type pg from 'pg';
import {
  LEGACY_PIPELINE,
  PR_FOLLOWED_STATES,
  type PrReviewDto,
  type PrRoundDto,
  type PrRoute,
  type PrRouteOverride,
  type TriageKind,
  type TaskRepoDto,
  type TaskState,
} from '@ai-factory/shared';
import type { FollowedPr } from '../domain/task';
import type { NewPrRound, PrReviewInput, PrRoundSync, PrTarget, TriageResult } from '../domain/pr';
import { iso } from '../util';
import { transaction } from './sql';
import type { Changes } from './changes';

export class PrRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly changes: Changes,
  ) {}

  async setTaskBranch(taskId: number, branch: string, headSha: string): Promise<void> {
    await this.pool.query('update tasks set branch = $2, head_sha = $3, updated_at = now() where id = $1', [
      taskId,
      branch,
      headSha,
    ]);
    await this.changes.notify('tasks');
  }

  async setTaskRepoBranch(taskId: number, repo: string, branch: string, headSha: string): Promise<void> {
    await this.pool.query(
      `insert into task_repos (task_id, repo, branch, head_sha) values ($1, $2, $3, $4)
       on conflict (task_id, repo) do update set branch = $3, head_sha = $4, updated_at = now()`,
      [taskId, repo, branch, headSha],
    );
    await this.changes.notify('tasks');
  }

  async setTaskRepoPr(taskId: number, repo: string, prNumber: number, prUrl: string): Promise<void> {
    await this.pool.query(
      'update task_repos set pr_number = $3, pr_url = $4, updated_at = now() where task_id = $1 and repo = $2',
      [taskId, repo, prNumber, prUrl],
    );
    await this.changes.notify('tasks');
  }

  async listTaskRepos(taskId: number): Promise<TaskRepoDto[]> {
    const { rows } = await this.pool.query<{
      repo: string;
      branch: string;
      head_sha: string;
      pr_number: number | null;
      pr_url: string | null;
    }>('select repo, branch, head_sha, pr_number, pr_url from task_repos where task_id = $1 order by repo', [taskId]);
    return rows.map((r) => ({
      repo: r.repo,
      branch: r.branch,
      headSha: r.head_sha,
      prNumber: r.pr_number,
      prUrl: r.pr_url,
    }));
  }

  async setTaskPr(taskId: number, prNumber: number, prUrl: string, prRepo: string | null = null): Promise<void> {
    await this.pool.query(
      'update tasks set pr_number = $2, pr_url = $3, pr_repo = $4, updated_at = now() where id = $1',
      [taskId, prNumber, prUrl, prRepo],
    );
    await this.changes.notify('tasks');
  }

  async listFollowedPrs(repo: string): Promise<FollowedPr[]> {
    const { rows } = await this.pool.query<{
      id: number;
      pr_number: number | null;
      pr_repo: string | null;
      state: TaskState;
      workflow_id: string;
      pr_review_id: number | null;
      pr_round: number;
      pr_conflict_base: string | null;
      base_branch: string | null;
      other_prs: { repo: string; number: number }[];
    }>(
      `select id, pr_number, pr_repo, state, workflow_id, pr_review_id, pr_round, pr_conflict_base, base_branch,
         coalesce((select jsonb_agg(jsonb_build_object('repo', r.repo, 'number', r.pr_number) order by r.repo)
           from task_repos r
           where r.task_id = tasks.id and r.pr_number is not null and r.repo <> coalesce(tasks.pr_repo, tasks.repo)),
           '[]'::jsonb) as other_prs
       from tasks
       where repo = $1 and state = any($2)
         and (pr_closed_at is null
           or (state = 'pr_closed'
             and pr_closed_at > now() - make_interval(days => coalesce((pipeline->>'prClosedDays')::int, $3))))
       order by id`,
      [repo, PR_FOLLOWED_STATES, LEGACY_PIPELINE.prClosedDays],
    );
    return rows.map((r) => ({
      taskId: r.id,
      prNumber: r.pr_number,
      prRepo: r.pr_repo,
      state: r.state,
      workflowId: r.workflow_id,
      prReviewId: r.pr_review_id,
      prRound: r.pr_round,
      prConflictBase: r.pr_conflict_base,
      baseBranch: r.base_branch,
      otherPrs: r.other_prs,
    }));
  }

  async setPrChecksMark(taskId: number, names: string[] | null): Promise<void> {
    await this.pool.query('update tasks set pr_checks_failed = $2, updated_at = now() where id = $1', [taskId, names]);
    await this.changes.notify('tasks');
  }

  async startCiRound(taskId: number, prRound: number, ciFailures: string, failed: string[]): Promise<void> {
    await transaction(this.pool, async (client) => {
      await client.query(
        `insert into pr_rounds (task_id, pr_round, kind, ci_failures, ci_failed) values ($1, $2, 'ci', $3, $4)
         on conflict (task_id, pr_round) do nothing`,
        [taskId, prRound, ciFailures, failed],
      );
      await client.query('update tasks set pr_round = $2, pr_checks_failed = null, updated_at = now() where id = $1', [
        taskId,
        prRound,
      ]);
    });
    await this.changes.notify('tasks');
  }

  async setPrConflict(taskId: number, base: string | null): Promise<void> {
    const { rowCount } = await this.pool.query(
      `update tasks set pr_conflict_base = $2::text, updated_at = now()
       where id = $1 and pr_conflict_base is distinct from $2::text`,
      [taskId, base],
    );
    if ((rowCount ?? 0) > 0) await this.changes.notify('tasks');
  }

  async pushedSha(taskId: number, repo: string | null): Promise<string | null> {
    const { rows } =
      repo === null
        ? await this.pool.query<{ sha: string | null }>('select pushed_sha as sha from tasks where id = $1', [taskId])
        : await this.pool.query<{ sha: string | null }>(
            'select pushed_sha as sha from task_repos where task_id = $1 and repo = $2',
            [taskId, repo],
          );
    return rows[0]?.sha ?? null;
  }

  async setPushedSha(taskId: number, repo: string | null, sha: string): Promise<void> {
    if (repo === null) await this.pool.query('update tasks set pushed_sha = $2 where id = $1', [taskId, sha]);
    else
      await this.pool.query('update task_repos set pushed_sha = $3 where task_id = $1 and repo = $2', [
        taskId,
        repo,
        sha,
      ]);
  }

  async startPrRound(
    taskId: number,
    prRound: number,
    input: NewPrRound,
    override: PrRouteOverride | null = null,
    ciFailures: string | null = null,
  ): Promise<void> {
    const lastReview = Math.max(0, ...input.reviews.map((r) => r.id));
    await transaction(this.pool, async (client) => {
      for (const r of input.reviews) {
        await client.query(
          `insert into pr_reviews (task_id, id, pr_round, author, body, url, submitted_at, pr_repo, pr_number)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (task_id, id) do nothing`,
          [taskId, r.id, prRound, r.author, r.body, r.url, r.submittedAt, r.prRepo ?? null, r.prNumber ?? null],
        );
      }
      for (const c of input.comments) {
        await client.query(
          `insert into pr_review_comments
             (task_id, pr_round, id, review_id, path, line, author, body, earlier, pr_repo, pr_number)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict (task_id, pr_round, id) do nothing`,
          [
            taskId,
            prRound,
            c.id,
            c.reviewId,
            c.path,
            c.line,
            c.author,
            c.body,
            c.earlier,
            c.prRepo ?? null,
            c.prNumber ?? null,
          ],
        );
      }
      await client.query(
        `insert into pr_rounds (task_id, pr_round, override, route, ci_failures) values ($1, $2, $3, $4, $5)
         on conflict (task_id, pr_round) do nothing`,
        [taskId, prRound, override, override === 'spec' ? 'spec' : null, ciFailures],
      );
      await client.query(
        `update tasks set pr_round = $2, pr_review_id = greatest(coalesce(pr_review_id, 0), $3), updated_at = now()
         where id = $1`,
        [taskId, prRound, lastReview],
      );
    });
    await this.changes.notify('tasks');
  }

  async prReviewInput(taskId: number, prRound: number): Promise<PrReviewInput> {
    type Mark = { kind: TriageKind | null; kind_reason: string | null };
    const mark = <T extends Mark>({ kind, kind_reason, ...rest }: T) => ({
      ...rest,
      ...(kind ? { kind, reason: kind_reason ?? '' } : {}),
    });
    type Repo = { repo: string | null };
    const withRepo = <T extends Repo>({ repo, ...rest }: T) => ({ ...rest, ...(repo ? { repo } : {}) });
    const reviews = await this.pool.query<{ id: number; author: string; body: string } & Mark & Repo>(
      `select id, author, body, kind, kind_reason, pr_repo as repo from pr_reviews
       where task_id = $1 and pr_round = $2 order by id`,
      [taskId, prRound],
    );
    const comments = await this.pool.query<
      Omit<PrReviewInput['comments'][number], 'kind' | 'reason' | 'repo'> & Mark & Repo
    >(
      `select id, path, line, author, body, earlier, kind, kind_reason, pr_repo as repo from pr_review_comments
       where task_id = $1 and pr_round = $2 order by earlier, id`,
      [taskId, prRound],
    );
    const round = await this.pool.query<{ sync: PrRoundSync | null }>(
      'select sync from pr_rounds where task_id = $1 and pr_round = $2',
      [taskId, prRound],
    );
    const sync = round.rows[0]?.sync;
    return {
      reviews: reviews.rows.map((r) => withRepo(mark(r))),
      comments: comments.rows.map((c) => withRepo(mark(c))),
      ...(sync ? { sync } : {}),
    };
  }

  async prRoundCiFailures(taskId: number, prRound: number): Promise<string | null> {
    const { rows } = await this.pool.query<{ ci_failures: string | null }>(
      'select ci_failures from pr_rounds where task_id = $1 and pr_round = $2',
      [taskId, prRound],
    );
    return rows[0]?.ci_failures ?? null;
  }

  async setPrRoundSync(taskId: number, prRound: number, sync: PrRoundSync): Promise<void> {
    await this.pool.query('update pr_rounds set sync = $3 where task_id = $1 and pr_round = $2', [
      taskId,
      prRound,
      JSON.stringify(sync),
    ]);
  }

  async prRoundInfo(
    taskId: number,
    prRound: number,
  ): Promise<{ override: PrRouteOverride | null; route: PrRoute | null }> {
    const { rows } = await this.pool.query<{ override: PrRouteOverride | null; route: PrRoute | null }>(
      'select override, route from pr_rounds where task_id = $1 and pr_round = $2',
      [taskId, prRound],
    );
    return rows[0] ?? { override: null, route: null };
  }

  async saveTriage(taskId: number, prRound: number, runId: string, t: TriageResult, route: PrRoute): Promise<void> {
    await transaction(this.pool, async (client) => {
      for (const r of t.reviews) {
        await client.query(
          `update pr_reviews set kind = $4, kind_reason = $5, reply = case when $4 = 'no_change' then $6 end
           where task_id = $1 and pr_round = $2 and id = $3`,
          [taskId, prRound, r.id, r.kind, r.reason, r.reply],
        );
      }
      for (const c of t.threads) {
        await client.query(
          `update pr_review_comments set kind = $4, kind_reason = $5,
             reply = case when $4 = 'no_change' and $6::text is not null then $6 else reply end,
             reply_run_id = case when $4 = 'no_change' and $6::text is not null then $7::uuid else reply_run_id end
           where task_id = $1 and pr_round = $2 and id = $3`,
          [taskId, prRound, c.id, c.kind, c.reason, c.reply, runId],
        );
      }
      await client.query(
        `insert into pr_rounds (task_id, pr_round, route, triage_run_id) values ($1, $2, $3, $4)
         on conflict (task_id, pr_round) do update set route = excluded.route, triage_run_id = excluded.triage_run_id`,
        [taskId, prRound, route, runId],
      );
    });
    await this.changes.notify('tasks');
  }

  async listPrRounds(taskId: number): Promise<PrRoundDto[]> {
    const { rows } = await this.pool.query<{
      pr_round: number;
      route: PrRoute | null;
      override: PrRouteOverride | null;
      kind: 'review' | 'ci';
      ci_failed: string[] | null;
    }>('select pr_round, route, override, kind, ci_failed from pr_rounds where task_id = $1 order by pr_round', [
      taskId,
    ]);
    return rows.map((r) => ({
      prRound: r.pr_round,
      route: r.route,
      override: r.override,
      kind: r.kind,
      ciFailed: r.ci_failed ?? [],
    }));
  }

  async savePrReplies(taskId: number, prRound: number, runId: string, replies: Map<number, string>): Promise<void> {
    for (const [id, reply] of replies) {
      await this.pool.query(
        `update pr_review_comments set reply = $4, reply_run_id = $5
         where task_id = $1 and pr_round = $2 and id = $3`,
        [taskId, prRound, id, reply, runId],
      );
    }
    if (replies.size) await this.changes.notify('tasks');
  }

  async unpostedPrReplies(
    taskId: number,
    prRound: number,
  ): Promise<({ id: number; reply: string | null } & PrTarget)[]> {
    const { rows } = await this.pool.query<{ id: number; reply: string | null } & PrTarget>(
      `select id, reply, pr_repo as "prRepo", pr_number as "prNumber" from pr_review_comments
       where task_id = $1 and pr_round = $2 and replied_at is null order by id`,
      [taskId, prRound],
    );
    return rows;
  }

  async prRoundReviewers(taskId: number, prRound: number): Promise<({ author: string } & PrTarget)[]> {
    const { rows } = await this.pool.query<{ author: string } & PrTarget>(
      `select author, pr_repo as "prRepo", pr_number as "prNumber" from pr_reviews
       where task_id = $1 and pr_round = $2 order by id`,
      [taskId, prRound],
    );
    return rows;
  }

  async markPrReplied(taskId: number, prRound: number, id: number): Promise<void> {
    await this.pool.query(
      'update pr_review_comments set replied_at = now() where task_id = $1 and pr_round = $2 and id = $3',
      [taskId, prRound, id],
    );
  }

  async listPrReviews(taskId: number): Promise<PrReviewDto[]> {
    const reviews = await this.pool.query<{
      id: number;
      pr_round: number;
      author: string;
      body: string;
      url: string | null;
      submitted_at: Date | null;
      kind: TriageKind | null;
      kind_reason: string | null;
      reply: string | null;
    }>(
      `select id, pr_round, author, body, url, submitted_at, kind, kind_reason, reply
       from pr_reviews where task_id = $1 order by id`,
      [taskId],
    );
    const comments = await this.pool.query<{
      id: number;
      pr_round: number;
      path: string | null;
      line: number | null;
      author: string;
      body: string;
      earlier: boolean;
      reply: string | null;
      replied_at: Date | null;
      kind: TriageKind | null;
      kind_reason: string | null;
    }>(
      `select id, pr_round, path, line, author, body, earlier, reply, replied_at, kind, kind_reason
       from pr_review_comments
       where task_id = $1 order by pr_round, earlier, id`,
      [taskId],
    );
    const firstOfRound = new Map<number, number>();
    for (const r of reviews.rows) if (!firstOfRound.has(r.pr_round)) firstOfRound.set(r.pr_round, r.id);
    return reviews.rows.map((r) => ({
      id: r.id,
      prRound: r.pr_round,
      author: r.author,
      body: r.body,
      url: r.url,
      submittedAt: iso(r.submitted_at),
      kind: r.kind,
      kindReason: r.kind_reason,
      reply: r.reply,
      comments:
        firstOfRound.get(r.pr_round) === r.id
          ? comments.rows
              .filter((c) => c.pr_round === r.pr_round)
              .map((c) => ({
                id: c.id,
                path: c.path,
                line: c.line,
                author: c.author,
                body: c.body,
                earlier: c.earlier,
                reply: c.reply,
                repliedAt: iso(c.replied_at),
                kind: c.kind,
                kindReason: c.kind_reason,
              }))
          : [],
    }));
  }

  async setPrEnd(taskId: number, end: { mergedAt: Date | null; closedAt: Date | null }): Promise<void> {
    const { rowCount } = await this.pool.query(
      `update tasks set pr_merged_at = $2, pr_closed_at = $3,
         pr_conflict_base = case when $2::timestamptz is null then pr_conflict_base end, updated_at = now()
       where id = $1`,
      [taskId, end.mergedAt, end.mergedAt ? null : end.closedAt],
    );
    if ((rowCount ?? 0) > 0) await this.changes.notify('tasks');
  }
}
