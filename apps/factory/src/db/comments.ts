import type pg from 'pg';
import type { SpecCommentDto, SpecCommentState } from '@ai-factory/shared';
import { iso } from '../util';
import { firstRow } from './sql';
import type { Changes } from './changes';

/** A comment with its login identity. The identity stays on the server. */
export type StoredComment = SpecCommentDto & { identity: { providerId: string; sub: string } | null };

export interface SpecCommentRow {
  id: number;
  version: number;
  block_id: string;
  block_text: string;
  body: string;
  body_original: string | null;
  translated: boolean;
  author: string;
  author_provider: string | null;
  author_sub: string | null;
  state: SpecCommentState;
  reply: string | null;
  reply_version: number | null;
  created_at: Date;
}

export function toComment(r: SpecCommentRow): StoredComment {
  return {
    identity:
      r.author_provider !== null && r.author_sub !== null ? { providerId: r.author_provider, sub: r.author_sub } : null,
    mine: false,
    id: r.id,
    version: r.version,
    blockId: r.block_id,
    blockText: r.block_text,
    body: r.body,
    bodyOriginal: r.body_original,
    translated: r.translated,
    author: r.author,
    state: r.state,
    reply: r.reply,
    replyVersion: r.reply_version,
    createdAt: iso(r.created_at),
  };
}

export class CommentRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly changes: Changes,
  ) {}

  async listComments(taskId: number): Promise<StoredComment[]> {
    const { rows } = await this.pool.query<SpecCommentRow>(
      'select * from spec_comments where task_id = $1 order by id',
      [taskId],
    );
    return rows.map(toComment);
  }

  async addComment(c: {
    taskId: number;
    version: number;
    blockId: string;
    blockText: string;
    body: string;
    bodyOriginal?: string | null;
    translated?: boolean;
    author: string;
    authorProvider?: string | null;
    authorSub?: string | null;
  }): Promise<SpecCommentDto> {
    const { rows } = await this.pool.query<SpecCommentRow>(
      `insert into spec_comments
         (task_id, version, block_id, block_text, body, body_original, translated, author, author_provider, author_sub)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
      [
        c.taskId,
        c.version,
        c.blockId,
        c.blockText,
        c.body,
        c.bodyOriginal ?? null,
        c.translated ?? true,
        c.author,
        c.authorProvider ?? null,
        c.authorSub ?? null,
      ],
    );
    await this.changes.notify('tasks');
    const { identity: _identity, ...dto } = toComment(firstRow(rows, 'Insert of a spec comment'));
    return dto;
  }

  /** The condition makes a repeat of the update harmless: an activity can run again. */
  async setCommentTranslation(taskId: number, id: number, body: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `update spec_comments set body = $3, translated = true, updated_at = now()
       where task_id = $1 and id = $2 and translated = false`,
      [taskId, id, body],
    );
    if (rowCount) await this.changes.notify('tasks');
    return !!rowCount;
  }

  /** `undefined`: no such comment. `null`: an old or automatic comment with no identity. */
  async commentAuthor(taskId: number, id: number): Promise<{ providerId: string; sub: string } | null | undefined> {
    const { rows } = await this.pool.query<{ author_provider: string | null; author_sub: string | null }>(
      'select author_provider, author_sub from spec_comments where task_id = $1 and id = $2',
      [taskId, id],
    );
    const r = rows[0];
    if (!r) return undefined;
    return r.author_provider !== null && r.author_sub !== null
      ? { providerId: r.author_provider, sub: r.author_sub }
      : null;
  }

  async removeOpenComment(taskId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `delete from spec_comments where task_id = $1 and id = $2 and state = 'open' and sent_run_id is null`,
      [taskId, id],
    );
    const changed = (rowCount ?? 0) > 0;
    if (changed) await this.changes.notify('tasks');
    return changed;
  }

  async resolveComment(taskId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `update spec_comments set state = 'resolved', updated_at = now()
       where task_id = $1 and id = $2 and state <> 'resolved'`,
      [taskId, id],
    );
    const changed = (rowCount ?? 0) > 0;
    if (changed) await this.changes.notify('tasks');
    return changed;
  }

  async openComments(taskId: number): Promise<StoredComment[]> {
    const { rows } = await this.pool.query<SpecCommentRow>(
      `select * from spec_comments where task_id = $1 and state = 'open' order by id`,
      [taskId],
    );
    return rows.map(toComment);
  }

  async markCommentsSent(ids: number[], runId: string): Promise<void> {
    if (!ids.length) return;
    await this.pool.query('update spec_comments set sent_run_id = $2 where id = any($1)', [ids, runId]);
    await this.changes.notify('tasks');
  }

  async applyReplies(runId: string, version: number, replies: Map<number, string>): Promise<void> {
    // One statement: PostgreSQL applies it fully or not at all.
    await this.pool.query(
      `update spec_comments c
       set state = 'answered',
         reply = coalesce(
           (select r.reply from unnest($2::bigint[], $3::text[]) as r(id, reply) where r.id = c.id),
           $4),
         reply_version = $5,
         updated_at = now()
       where c.sent_run_id = $1 and c.state = 'open'`,
      [runId, [...replies.keys()], [...replies.values()], 'The agent gave no reply to this comment.', version],
    );
    await this.changes.notify('tasks');
  }
}
