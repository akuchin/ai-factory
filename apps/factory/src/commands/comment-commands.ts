import { translateToEnglish } from '../translation/to-english';
import { checkNewComment } from '../domain/spec-comments';
import type { Store } from '../db/store';
import type { Task } from '../domain/task';
import type { ConfigHolder } from '../config-holder';
import type { RepoTranslators } from '../translation/select';
import { errorMessage, log } from '../util';
import { reviewLanguage } from './review-language';
import type { CommandError, CommandResult } from './task-commands';

export interface CommentCommandsDeps {
  store: {
    spec: Pick<Store['spec'], 'getSpecVersion'>;
    comments: Pick<Store['comments'], 'addComment' | 'commentAuthor' | 'removeOpenComment' | 'resolveComment'>;
  };
  holder: Pick<ConfigHolder, 'current'>;
  translators: RepoTranslators | null;
}

type NewCommentInput = Parameters<typeof checkNewComment>[0];
type Author = { author: string; authorProvider?: string; authorSub?: string };

export interface DeleteActor {
  loginOn: boolean;
  isAuthor: (author: { providerId: string; sub: string }) => boolean;
  canApprove: boolean;
}

const badInput = (error: string): CommandError => ({ ok: false, kind: 'bad_input', error });

export function createCommentCommands({ store, holder, translators }: CommentCommandsDeps) {
  const reviewError = (task: Task): CommandError | null =>
    task.state === 'spec_review'
      ? null
      : { ok: false, kind: 'conflict', error: 'Comments are possible only during the spec review.' };

  return {
    reviewError,

    async add(task: Task, input: NewCommentInput, author: Author) {
      if (input.bodyOriginal?.trim()) {
        const language = reviewLanguage(holder.current(), task.repo, input.lang);
        if (!language.ok) return language;
      } else if (input.lang !== undefined) {
        return badInput('A comment with no original text has no language.');
      }
      const checked = await checkNewComment(input, (v) => store.spec.getSpecVersion(task.id, v));
      if (!checked.ok) return checked;
      const saved = await store.comments.addComment({ taskId: task.id, ...checked.comment, ...author });
      return { ok: true as const, saved };
    },

    async translate(task: Task, input: { text: string; lang: string }): Promise<CommandResult<{ text: string }>> {
      const language = reviewLanguage(holder.current(), task.repo, input.lang);
      if (!language.ok) return language;
      const text = input.text.trim();
      if (!text) return badInput('Write the comment text.');
      const translator = translators?.forRepo(task.repo);
      if (!translator) return { ok: false, kind: 'unavailable', error: 'The factory has no translator.' };
      try {
        return { ok: true, text: await translateToEnglish(translator, text, input.lang) };
      } catch (err) {
        log('http', `Translation of a comment of task ${task.id} failed: ${errorMessage(err)}`);
        return { ok: false, kind: 'failed', error: `The translation failed: ${errorMessage(err)}` };
      }
    },

    async remove(task: Task, commentId: number, actor: DeleteActor): Promise<CommandResult> {
      if (actor.loginOn) {
        const author = await store.comments.commentAuthor(task.id, commentId);
        if (author !== undefined && !(author && actor.isAuthor(author)) && !actor.canApprove) {
          return {
            ok: false,
            kind: 'forbidden',
            error: 'Only the author of the comment or an approver can remove it.',
          };
        }
      }
      const ok = await store.comments.removeOpenComment(task.id, commentId);
      if (!ok) return { ok: false, kind: 'conflict', error: 'Only an open comment that no run used can be removed.' };
      return { ok: true };
    },

    async resolve(task: Task, commentId: number): Promise<CommandResult> {
      const ok = await store.comments.resolveComment(task.id, commentId);
      if (!ok) return { ok: false, kind: 'conflict', error: 'The comment is already resolved.' };
      return { ok: true };
    },
  };
}

export type CommentCommands = ReturnType<typeof createCommentCommands>;
