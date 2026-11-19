import { TASK_STATE_INFO, type TaskState } from '@ai-factory/shared';
import { errorMessage, log } from '../util';
import { type Deps, repoOf, taskSettings, taskUrl } from './deps';

/** A GitHub error does not stop the task. */
export async function publishStatus(
  deps: Pick<Deps, 'config' | 'store' | 'github'>,
  taskId: number,
  state: TaskState,
  error?: string,
): Promise<void> {
  const { config, store } = deps;
  const task = await store.getTask(taskId);
  // A story has no issue. The epic page shows its state.
  if (!task || task.kind === 'story') return;
  const { github } = taskSettings(deps, task);
  if (!github.write) return;
  const repo = repoOf(config, task.repo);
  const label = TASK_STATE_INFO[state].label;
  try {
    if (task.statusLabel !== label) {
      await github.setStatusLabel(repo, task.issueNumber, label);
      await store.setStatusLabel(taskId, label);
    }
    const comment = statusComment(state, error, taskUrl(config, taskId), task.kind === 'epic');
    if (comment) await github.comment(repo, task.issueNumber, comment);
  } catch (err) {
    log('github', `task ${taskId}: cannot publish the status "${state}": ${errorMessage(err)}`);
  }
}

export function statusComment(state: TaskState, error: string | undefined, url: string, epic = false): string | null {
  if (epic && state === 'spec_review')
    return `AI Factory: the plan of the epic waits for a review. Open the task page to comment and approve: ${url}#spec`;
  switch (state) {
    case 'epic_blocked': {
      const detail = (error ?? 'No detail.').replace(/\n/g, '\n> ');
      return `AI Factory: the epic is blocked.\n\n> ${detail}\n\nA person must decide on the task page: ${url}#epic`;
    }
    case 'failed': {
      const detail = (error ?? 'No detail.').replace(/\n/g, '\n> ');
      return `AI Factory: the task failed.\n\n> ${detail}\n\nThe task page has the log and a "Retry" button: ${url}`;
    }
    case 'spec_review':
      return `AI Factory: the spec waits for a review. Open the task page to comment and approve: ${url}#spec`;
    case 'needs_spec_change':
      return (
        'AI Factory: the developer agent found a problem in the approved spec. ' +
        `A person must decide: ${url}#problem`
      );
    case 'cancelled':
      return `AI Factory: the task is cancelled. The branch stays. Task page: ${url}`;
    default:
      return null;
  }
}
