import type pg from 'pg';
import type {
  ApprovalUser,
  SpecProblemDto,
  SpecVersionDto,
  EpicPlan,
  MermaidError,
  SpecAnswer,
  SpecApprovalKind,
  SpecProblemAction,
  SpecQuestion,
} from '@ai-factory/shared';
import { iso } from '../util';
import { firstRow } from './sql';
import type { Changes } from './changes';

export interface SpecVersionRow {
  version: number;
  content: string;
  base_sha: string | null;
  run_id: string;
  created_at: Date;
  mermaid_errors: MermaidError[];
  questions: SpecQuestion[] | null;
  answers: SpecAnswer[];
  plan: EpicPlan | null;
  repos: string[] | null;
}

export function toSpecVersion(r: SpecVersionRow): SpecVersionDto {
  return {
    version: r.version,
    content: r.content,
    baseSha: r.base_sha,
    runId: r.run_id,
    createdAt: iso(r.created_at),
    mermaidErrors: r.mermaid_errors,
    questions: r.questions,
    answers: r.answers,
    plan: r.plan ?? null,
    repos: r.repos ?? null,
  };
}

export interface SpecProblemRow {
  id: number;
  run_id: string;
  content: string;
  action: SpecProblemAction | null;
  instruction: string | null;
  created_at: Date;
  resolved_at: Date | null;
}

export function toProblem(r: SpecProblemRow): SpecProblemDto {
  return {
    id: r.id,
    runId: r.run_id,
    content: r.content,
    action: r.action,
    instruction: r.instruction,
    createdAt: iso(r.created_at),
    resolvedAt: iso(r.resolved_at),
  };
}

export class SpecRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly changes: Changes,
  ) {}

  async latestSpec(taskId: number): Promise<{ version: number; content: string } | null> {
    const { rows } = await this.pool.query<{ version: number; content: string }>(
      'select version, content from spec_versions where task_id = $1 order by version desc limit 1',
      [taskId],
    );
    return rows[0] ? { version: rows[0].version, content: rows[0].content } : null;
  }

  async saveSpec(
    taskId: number,
    runId: string,
    content: string,
    extra: {
      baseSha?: string | null;
      mermaidErrors?: MermaidError[];
      questions?: SpecQuestion[] | null;
      plan?: EpicPlan | null;
      repos?: string[] | null;
    } = {},
  ): Promise<number> {
    const { rows } = await this.pool.query<{ version: number }>(
      `insert into spec_versions (task_id, version, run_id, content, base_sha, mermaid_errors, questions, plan, repos)
       select $1, coalesce(max(version), 0) + 1, $2, $3, $4, $5, $6, $7, $8 from spec_versions where task_id = $1
       returning version`,
      [
        taskId,
        runId,
        content,
        extra.baseSha ?? null,
        JSON.stringify(extra.mermaidErrors ?? []),
        extra.questions ? JSON.stringify(extra.questions) : null,
        extra.plan ? JSON.stringify(extra.plan) : null,
        extra.repos ? JSON.stringify(extra.repos) : null,
      ],
    );
    await this.changes.notify('tasks');
    return firstRow(rows, 'Insert of a spec version').version;
  }

  async listSpecVersions(taskId: number): Promise<SpecVersionDto[]> {
    const { rows } = await this.pool.query<SpecVersionRow>(
      'select * from spec_versions where task_id = $1 order by version',
      [taskId],
    );
    return rows.map(toSpecVersion);
  }

  async getSpecVersion(taskId: number, version: number): Promise<SpecVersionDto | null> {
    const { rows } = await this.pool.query<SpecVersionRow>(
      'select * from spec_versions where task_id = $1 and version = $2',
      [taskId, version],
    );
    return rows[0] ? toSpecVersion(rows[0]) : null;
  }

  async saveAnswers(taskId: number, version: number, answers: SpecAnswer[]): Promise<void> {
    const spec = await this.getSpecVersion(taskId, version);
    if (!spec) throw new Error(`Spec v${version} of task ${taskId} does not exist.`);
    const ids = new Set(answers.map((a) => a.questionId));
    const merged = [...spec.answers.filter((a) => !ids.has(a.questionId)), ...answers];
    await this.pool.query('update spec_versions set answers = $3 where task_id = $1 and version = $2', [
      taskId,
      version,
      JSON.stringify(merged),
    ]);
    await this.changes.notify('tasks');
  }

  async getTranslations(lang: string, hashes: string[]): Promise<Map<string, string>> {
    if (!hashes.length) return new Map();
    const { rows } = await this.pool.query<{ block_hash: string; text: string }>(
      'select block_hash, text from spec_translations where lang = $1 and block_hash = any($2)',
      [lang, hashes],
    );
    return new Map(rows.map((r) => [r.block_hash, r.text]));
  }

  async saveTranslations(lang: string, model: string, items: { hash: string; text: string }[]): Promise<void> {
    if (!items.length) return;
    await this.pool.query(
      `insert into spec_translations (block_hash, lang, model, text)
       select h, $1, $2, t from unnest($3::text[], $4::text[]) as x(h, t)
       on conflict do nothing`,
      [lang, model, items.map((i) => i.hash), items.map((i) => i.text)],
    );
  }

  async addProblem(taskId: number, runId: string, content: string): Promise<number> {
    const { rows } = await this.pool.query<{ id: number }>(
      'insert into spec_problems (task_id, run_id, content) values ($1, $2, $3) returning id',
      [taskId, runId, content],
    );
    await this.changes.notify('tasks');
    return firstRow(rows, 'Insert of a spec problem').id;
  }

  async listProblems(taskId: number): Promise<SpecProblemDto[]> {
    const { rows } = await this.pool.query<SpecProblemRow>(
      'select * from spec_problems where task_id = $1 order by id',
      [taskId],
    );
    return rows.map(toProblem);
  }

  async latestProblem(taskId: number): Promise<SpecProblemDto | null> {
    const { rows } = await this.pool.query<SpecProblemRow>(
      'select * from spec_problems where task_id = $1 order by id desc limit 1',
      [taskId],
    );
    return rows[0] ? toProblem(rows[0]) : null;
  }

  async resolveProblem(taskId: number, action: SpecProblemAction, instruction: string | null): Promise<void> {
    await this.pool.query(
      `update spec_problems set action = $2, instruction = $3, resolved_at = now()
       where id = (select max(id) from spec_problems where task_id = $1) and resolved_at is null`,
      [taskId, action, instruction],
    );
    await this.changes.notify('tasks');
  }

  async setSpecChanges(taskId: number, n: number): Promise<void> {
    await this.pool.query('update tasks set spec_changes = $2 where id = $1', [taskId, n]);
    await this.changes.notify('tasks');
  }

  async setApprovedSpec(
    taskId: number,
    version: number,
    path: string,
    sha: string,
    by: SpecApprovalKind | null = null,
    user: ApprovalUser | null = null,
  ): Promise<void> {
    await this.pool.query(
      `update tasks set approved_spec_version = $2, approved_spec_path = $3, approved_spec_sha = $4,
         approved_spec_by = $5, approved_spec_user_provider = $6, approved_spec_user_sub = $7,
         approved_spec_user_name = $8, updated_at = now()
       where id = $1`,
      [taskId, version, path, sha, by, user?.providerId ?? null, user?.sub ?? null, user?.name ?? null],
    );
    await this.changes.notify('tasks');
  }
}
