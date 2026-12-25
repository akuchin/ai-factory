import type { Finding, ResolvedPipeline, SpecProblemAction } from '@ai-factory/shared';
import type { SpecMode } from '../activities';
import type { SyncRepo } from '../sync';
import type { Runtime } from './runtime';
import type { TaskWorkflowInput, TaskWorkflowResult } from './task-types';

export interface Cycle {
  readonly specChanges: number;
  readonly instruction: string | null;
  readonly reviewPending: boolean;
  readonly mergeConflict: string | null;
  readonly conflictRounds: number;
  readonly syncFirst: boolean;
  readonly pushReplies: boolean;
  readonly checkedTips: Readonly<Record<string, string>>;
  readonly baselineDone: boolean;
  readonly scriptsNote?: string | null;
}

export interface Push {
  readonly draft: boolean;
  readonly findings: readonly Finding[];
  readonly syncNote: string | null;
  readonly noPush: boolean;
  readonly emptyConflictRound: boolean;
  readonly conflictCycle: ReadonlyMap<string, SyncRepo> | null;
  readonly repos: readonly SyncRepo[] | null;
}

export interface PrState {
  readonly note: string;
  readonly ended: 'merged' | 'closed' | undefined;
  readonly draft: boolean;
  readonly openFindings: number;
}

export type TaskNext =
  | { step: 'spec'; mode: SpecMode; cycle: Cycle }
  | { step: 'code'; cycle: Cycle; start?: { findings: readonly Finding[]; round: number } }
  | { step: 'publish'; cycle: Cycle; push: Push }
  | { step: 'pr_rounds'; cycle: Cycle; pr: PrState }
  | { step: 'done'; result: TaskWorkflowResult };

export type Decision = { action: Exclude<SpecProblemAction, 'cancel'>; instruction: string | null };

export interface StepContext {
  readonly w: Runtime;
  readonly input: TaskWorkflowInput;
  readonly pipeline: ResolvedPipeline;
  readonly specPipeline: ResolvedPipeline;
  readonly decision: { readonly peek: () => Decision | null; readonly clear: () => void };
  readonly earlyBaseline: boolean;
}

export const taskResult = (
  w: Runtime,
  p: { draft: boolean; openFindings: number },
  merged: boolean,
): TaskWorkflowResult => ({
  draft: p.draft,
  rounds: w.rt.round,
  openFindings: p.openFindings,
  merged,
  prRounds: w.rt.prRound,
});
