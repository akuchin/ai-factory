import type { Diagram } from '../.vitepress/theme/diagram-layout';
import { prRound } from './pr-round';
import { runtime } from './runtime';
import { taskLifecycle } from './task-lifecycle';
import { triggers } from './triggers';

export const diagrams = {
  'pr-round': prRound,
  runtime,
  'task-lifecycle': taskLifecycle,
  triggers,
} satisfies Record<string, Diagram>;
