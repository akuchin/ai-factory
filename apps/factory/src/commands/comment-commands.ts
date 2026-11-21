import { checkNewComment } from '../domain/spec-comments';
import type { Store } from '../db/store';
import type { Task } from '../domain/task';
import type { CommandError, CommandResult } from './task-commands';

export interface CommentCommandsDeps {
  store: Pick<Store, 'getSpecVersion' | 'addComment' | 'commentAuthor' | 'removeOpenComment' | 'resolveComment'>;
}

type NewCommentInput = Parameters<typeof checkNewComment>[0];
type Author = { author: string; authorProvider?: string; authorSub?: string };

/** The route computes these from the request: the service does not know HTTP, users, or rights. */
export interface DeleteActor {
  loginOn: boolean;
  isAuthor: (author: { providerId: string; sub: string }) => boolean;
  canApprove: boolean;
}

export function createCommentCommands({ store }: CommentCommandsDeps) {
  const reviewError = (task: Task): CommandError | null =>
    task.state === 'spec_review'
      ? null
      : { ok: false, kind: 'conflict', error: 'Comments are possible only during the spec review.' };

  return {
    reviewError,

    async add(task: Task, input: NewCommentInput, author: Author) {
      const checked = await checkNewComment(input, (v) => store.getSpecVersion(task.id, v));
      if (!checked.ok) return checked;
      const saved = await store.addComment({ taskId: task.id, ...checked.comment, ...author });
      return { ok: true as const, saved };
    },

    async remove(task: Task, commentId: number, actor: DeleteActor): Promise<CommandResult> {
      if (actor.loginOn) {
        const author = await store.commentAuthor(task.id, commentId);
        if (author !== undefined && !(author && actor.isAuthor(author)) && !actor.canApprove) {
          return {
            ok: false,
            kind: 'forbidden',
            error: 'Only the author of the comment or an approver can remove it.',
          };
        }
      }
      const ok = await store.removeOpenComment(task.id, commentId);
      if (!ok) return { ok: false, kind: 'conflict', error: 'Only an open comment that no run used can be removed.' };
      return { ok: true };
    },

    async resolve(task: Task, commentId: number): Promise<CommandResult> {
      const ok = await store.resolveComment(task.id, commentId);
      if (!ok) return { ok: false, kind: 'conflict', error: 'The comment is already resolved.' };
      return { ok: true };
    },
  };
}

export type CommentCommands = ReturnType<typeof createCommentCommands>;
