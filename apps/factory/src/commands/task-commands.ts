import type { SignalDefinition } from '@temporalio/workflow';
import {
  type AnswerQuestionsRequest,
  type ApprovalUser,
  CANCELLABLE_STATES,
  type EpicAction,
  RETRYABLE_STATES,
  STOPPABLE_STATES,
} from '@ai-factory/shared';
import type { Store } from '../db/store';
import type { Task } from '../domain/task';
import { checkAnswers } from '../domain/spec-comments';
import {
  approveSpecSignal,
  cancelSignal,
  type EpicActionMessage,
  epicActionSignal,
  requestChangesSignal,
  resolveConflictSignal,
  resolveProblemSignal,
  retrySignal,
  stopSignal,
} from '../temporal/signals';

export type CommandError = { ok: false; kind: 'conflict' | 'bad_input' | 'forbidden'; error: string };
export type CommandResult<T = object> = ({ ok: true } & T) | CommandError;

export interface SignalClient {
  workflow: {
    // biome-ignore lint/suspicious/noExplicitAny: the signal types differ, and the client type of Temporal needs this.
    getHandle(workflowId: string): { signal(def: SignalDefinition<any>, ...args: any[]): Promise<void> };
  };
}

type EpicActionInput = {
  action: EpicAction;
  key?: string;
  instruction?: string;
};

type ResolveProblemInput = { action: 'change_spec' | 'continue'; instruction?: string | null };

type PrecheckAction = 'approveSpec' | 'answerQuestions' | 'epicAction' | 'resolveProblem';

export interface TaskCommandsDeps {
  store: Pick<Store, 'latestSpec' | 'getSpecVersion' | 'saveAnswers' | 'addComment' | 'openComments' | 'getTaskExtra'>;
  temporal: SignalClient;
}

const conflict = (error: string): CommandError => ({ ok: false, kind: 'conflict', error });
const badInput = (error: string): CommandError => ({ ok: false, kind: 'bad_input', error });

const specReviewError = (task: Task): CommandError | null =>
  task.state === 'spec_review' ? null : conflict('The spec does not wait for a review.');

const epicError = (task: Task): CommandError | null => {
  if (task.kind !== 'epic') return conflict('The task is not an epic.');
  if (task.state !== 'epic_blocked' && task.state !== 'stories_running') {
    return conflict(`An epic in the state "${task.state}" takes no decision.`);
  }
  return null;
};

const problemError = (task: Task): CommandError | null =>
  task.state === 'needs_spec_change' ? null : conflict('The task does not wait for a decision.');

// The route calls this before it reads the body: a wrong state with a wrong body gives the state error.
const precheck = (action: PrecheckAction, task: Task): CommandError | null => {
  switch (action) {
    case 'approveSpec':
    case 'answerQuestions':
      return specReviewError(task);
    case 'epicAction':
      return epicError(task);
    case 'resolveProblem':
      return problemError(task);
  }
};

const signalOf = (temporal: SignalClient) => (task: Task) => temporal.workflow.getHandle(task.workflowId);

function runControlCommands(temporal: SignalClient) {
  const signal = signalOf(temporal);
  return {
    async stop(task: Task): Promise<CommandResult> {
      if (!STOPPABLE_STATES.includes(task.state)) {
        return conflict(`A task in the state "${task.state}" cannot stop.`);
      }
      await signal(task).signal(stopSignal);
      return { ok: true };
    },

    async retry(task: Task): Promise<CommandResult> {
      if (!RETRYABLE_STATES.includes(task.state)) {
        return conflict(`A task in the state "${task.state}" cannot retry.`);
      }
      await signal(task).signal(retrySignal);
      return { ok: true };
    },

    async resolveConflicts(task: Task): Promise<CommandResult> {
      if (task.kind !== 'task') return conflict('Only a usual task has a conflict round.');
      if (task.state !== 'pr_ready') return conflict(`A task in the state "${task.state}" has no conflict round.`);
      if (task.prConflictBase === null) return conflict('The PR has no conflict with the base branch.');
      await signal(task).signal(resolveConflictSignal, { source: 'person' });
      return { ok: true };
    },

    async cancel(task: Task): Promise<CommandResult> {
      if (!CANCELLABLE_STATES.includes(task.state)) {
        return conflict(`A task in the state "${task.state}" cannot be cancelled.`);
      }
      await signal(task).signal(cancelSignal);
      return { ok: true };
    },
  };
}

function specCommands({ store, temporal }: TaskCommandsDeps) {
  const signal = signalOf(temporal);
  return {
    async approveSpec(
      task: Task,
      input: { version: number },
      approval: { user?: ApprovalUser },
    ): Promise<CommandResult> {
      const wrong = precheck('approveSpec', task);
      if (wrong) return wrong;
      const latest = await store.latestSpec(task.id);
      if (!latest || latest.version !== input.version) {
        return conflict(`Only the last version (v${latest?.version ?? 0}) can be approved. Reload the page.`);
      }
      await signal(task).signal(approveSpecSignal, { version: input.version, ...approval });
      return { ok: true };
    },

    async answerQuestions(
      task: Task,
      input: AnswerQuestionsRequest,
      author: { author: string; authorProvider?: string; authorSub?: string },
      approval: { user?: ApprovalUser },
    ): Promise<CommandResult<{ approved: boolean }>> {
      const wrong = precheck('answerQuestions', task);
      if (wrong) return wrong;
      const latest = await store.latestSpec(task.id);
      if (!latest || latest.version !== input.version) {
        return conflict(`Only the last version (v${latest?.version ?? 0}) can get answers. Reload the page.`);
      }
      const spec = await store.getSpecVersion(task.id, latest.version);
      if (!spec) return conflict('The spec version does not exist.');
      const checked = checkAnswers(input, spec);
      if (!checked.ok) return checked;
      await store.saveAnswers(task.id, spec.version, checked.answers);
      for (const c of checked.comments) await store.addComment({ taskId: task.id, ...c, ...author });
      const handle = signal(task);
      // Open comments of the person also go to the revision. With them, the recommended answers are not enough.
      if (checked.allRecommended && (await store.openComments(task.id)).length === 0) {
        await handle.signal(approveSpecSignal, { version: spec.version, ...approval });
        return { ok: true, approved: true };
      }
      await handle.signal(requestChangesSignal);
      return { ok: true, approved: false };
    },

    async requestChanges(task: Task): Promise<CommandResult> {
      const wrong = specReviewError(task);
      if (wrong) return wrong;
      if ((await store.openComments(task.id)).length === 0) return conflict('Add one or more comments first.');
      await signal(task).signal(requestChangesSignal);
      return { ok: true };
    },
  };
}

function epicCommands({ store, temporal }: TaskCommandsDeps) {
  const signal = signalOf(temporal);
  return {
    async epicAction(task: Task, a: EpicActionInput): Promise<CommandResult> {
      const wrong = epicError(task);
      if (wrong) return wrong;
      if ((a.action === 'skip' || a.action === 'restart') && !a.key) return badInput('Give the key of the story.');
      let message: EpicActionMessage;
      if (a.action === 'skip' || a.action === 'restart') message = { action: a.action, key: a.key ?? '' };
      else if (a.action === 'replan') message = { action: a.action, instruction: (a.instruction ?? '').trim() };
      else message = { action: a.action };
      await signal(task).signal(epicActionSignal, message);
      return { ok: true };
    },

    async resolveProblem(task: Task, input: ResolveProblemInput): Promise<CommandResult> {
      const wrong = problemError(task);
      if (wrong) return wrong;
      const { action } = input;
      const instruction = (input.instruction ?? '').trim();
      if (action === 'continue' && !instruction) return badInput('Write the instruction for the agent.');
      const { pipeline, specChanges } = await store.getTaskExtra(task.id);
      if (action === 'change_spec' && pipeline && specChanges >= pipeline.maxSpecChanges) {
        return conflict(`The spec changed ${specChanges} times. The limit is ${pipeline.maxSpecChanges}.`);
      }
      await signal(task).signal(resolveProblemSignal, {
        action,
        instruction: action === 'continue' ? instruction : null,
      });
      return { ok: true };
    },
  };
}

/*
 * The signal handlers of the workflow check the state again, because a signal can arrive after the state changed.
 * The checks here only give a fast and clear reply to the user.
 */
export function createTaskCommands(deps: TaskCommandsDeps) {
  return { precheck, ...runControlCommands(deps.temporal), ...specCommands(deps), ...epicCommands(deps) };
}

export type TaskCommands = ReturnType<typeof createTaskCommands>;
