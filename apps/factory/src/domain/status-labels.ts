import { TASK_STATE_INFO } from '@ai-factory/shared';

const DEFAULT_LABEL_COLOR = 'c5def5';

/** The label "factory" that starts a task is not in this list. */
export const STATUS_LABELS = [...new Set(Object.values(TASK_STATE_INFO).map((s) => s.label))];

export const staleStatusLabels = (present: string[], keep: string): string[] =>
  present.filter((n) => n !== keep && STATUS_LABELS.includes(n));

export const statusLabelColor = (name: string): string =>
  Object.values(TASK_STATE_INFO).find((i) => i.label === name)?.color ?? DEFAULT_LABEL_COLOR;
