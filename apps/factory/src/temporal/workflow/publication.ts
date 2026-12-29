import { emptyRoundNote, mergeBaseText } from '../../domain/story';
import { publishPr } from './follow-pr';
import { act, gitAct } from './options';
import { failUntilRetry, guarded, setState } from './runtime';
import { type Cycle, type Push, type StepContext, type TaskNext, taskResult } from './task-steps';

const withStop = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

export async function publishStep(ctx: StepContext, cycle: Cycle, push: Push): Promise<TaskNext> {
  const { w, input, pipeline } = ctx;
  const { taskId } = w;
  const { draft, noPush } = push;
  const openFindings = draft ? push.findings.filter((f) => f.severity === 'blocking').length : 0;
  const noPr = input.story && !draft && pipeline.epic.storyPr === 'on_problem';
  const pr =
    noPr || noPush
      ? { note: push.syncNote ?? '', ended: undefined }
      : await publishPr(w, draft, [...push.findings], push.syncNote, push.repos && [...push.repos]);
  if (push.conflictCycle && !noPush && !pr.ended && !cycle.pushReplies) {
    const repos = [...push.conflictCycle.values()];
    await guarded(w, 'pr', () => act.finishConflictRound({ taskId, repos }));
  }

  if (input.story && !draft && !pr.ended) {
    const m = await guarded(w, 'merge', () =>
      noPr ? gitAct.mergeStoryBranch({ taskId }) : gitAct.mergeStory({ taskId }),
    );
    if (m.merged) {
      await setState(w, 'merged', null, { note: m.note });
      return { step: 'done', result: taskResult(w, { draft, openFindings }, true) };
    }
    if ('moved' in m) {
      return { step: 'code', cycle: { ...cycle, syncFirst: true, mergeConflict: null, reviewPending: false } };
    }
    const maxConflictRounds = pipeline.epic.maxConflictRounds;
    if (cycle.conflictRounds >= maxConflictRounds) {
      await failUntilRetry(
        w,
        'merge',
        `The factory cannot merge the story PR into the epic branch after ${cycle.conflictRounds} conflict rounds: ` +
          `${withStop(m.conflict)}${emptyRoundNote(push.emptyConflictRound)} "Retry" gives one more conflict round.`,
      );
    }
    const mergeConflict = mergeBaseText(
      `The story cannot merge into the base branch (${m.conflict}). Other stories of the epic changed the base branch.`,
      'the merged stories',
    );
    return {
      step: 'code',
      cycle: { ...cycle, conflictRounds: cycle.conflictRounds + 1, mergeConflict, reviewPending: false },
    };
  }
  return {
    step: 'pr_rounds',
    cycle: { ...cycle, pushReplies: false },
    pr: { note: pr.note, ended: pr.ended, draft, openFindings },
  };
}
