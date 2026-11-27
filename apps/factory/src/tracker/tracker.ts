import { TASK_STATE_INFO, type TaskState } from '@ai-factory/shared';
import type { IssueSnapshot } from '../domain/issue';
import type { TriggeredIssue } from '../domain/task';
import type { Probe } from '../github/code-host';
import type { RepoSettings } from '../github/github';

export type TrackerStatus = 'working' | 'needs-you' | 'failed' | 'pr-ready' | 'done';

export function trackerStatusOf(state: TaskState): TrackerStatus {
  return TASK_STATE_INFO[state].label.replace(/^factory-/, '') as TrackerStatus;
}

export interface Tracker {
  readonly write: boolean;
  withWrite(write: boolean): Tracker;
  triggeredIssues(r: RepoSettings): Promise<TriggeredIssue[]>;
  triggeredAt(r: RepoSettings, number: number, notAfter: Date): Promise<Date | null>;
  issueSnapshot(r: RepoSettings, number: number): Promise<IssueSnapshot>;
  setStatus(r: RepoSettings, number: number, status: TrackerStatus): Promise<void>;
  comment(r: RepoSettings, number: number, body: string): Promise<void>;
  probeTrigger(r: RepoSettings): Promise<Probe<null>>;
}
