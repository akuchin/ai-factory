import { DONE_STATES, NEEDS_PERSON_STATES, taskStage, type TaskState } from '@ai-factory/shared';

type StagedTask = { state: TaskState; stepState: TaskState | null };

export function stage(t: StagedTask): number {
  return taskStage(t.state, t.stepState);
}

export function stageTone(t: StagedTask): string {
  if (DONE_STATES.includes(t.state)) return 'bg-success';
  if (t.state === 'failed') return 'bg-error';
  if (NEEDS_PERSON_STATES.includes(t.state)) return 'bg-warning';
  if (t.state === 'cancelled') return 'bg-(--ui-text-muted)';
  return 'bg-info';
}

export function stagePartTone(t: StagedTask, i: number): string {
  if (DONE_STATES.includes(t.state) || i === stage(t)) return stageTone(t);
  return i < stage(t) ? 'bg-success' : 'bg-(--ui-border)';
}
