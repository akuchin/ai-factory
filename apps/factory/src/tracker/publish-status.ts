import type { Config } from '../config';
import { requireRepo } from '../config/select';
import type { Store } from '../db/store';
import { TASK_STATE_INFO, type TaskState } from '@ai-factory/shared';
import { errorMessage, log } from '../util';
import { type Tracker, trackerStatusOf, taskTracker } from './tracker';
import { taskUrl } from '../task-repo';

export async function publishStatus(
  deps: { config: Config; store: { tasks: Pick<Store['tasks'], 'getTask' | 'setStatusLabel'> }; tracker: Tracker },
  taskId: number,
  state: TaskState,
  error?: string,
): Promise<void> {
  const { config, store } = deps;
  const task = await store.tasks.getTask(taskId);
  if (!task || task.kind === 'story') return;
  const tracker = taskTracker(deps.tracker, task);
  if (!tracker.write) return;
  const label = TASK_STATE_INFO[state].label;
  try {
    const repo = requireRepo(config, task.repo);
    if (task.statusLabel !== label || state === 'merged') {
      await tracker.setStatus(repo, task.issueKey, trackerStatusOf(state));
      await store.tasks.setStatusLabel(taskId, label);
    }
    const comment = statusComment(state, error, taskUrl(config, taskId), task.kind === 'epic');
    if (comment) await tracker.comment(repo, task.issueKey, comment);
  } catch (err) {
    log('github', `task ${taskId}: cannot publish the status "${state}": ${errorMessage(err)}`);
  }
}

function statusComment(state: TaskState, error: string | undefined, url: string, epic = false): string | null {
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
