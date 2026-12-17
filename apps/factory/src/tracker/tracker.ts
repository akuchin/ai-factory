import { TASK_STATE_INFO, type TaskState } from '@ai-factory/shared';
import type { IssueSnapshot } from '../domain/issue';
import type { TriggeredIssue } from '../domain/task';
import type { Probe } from '../github/code-host';
import type { RepoSettings } from '../github/github';

export type TrackerStatus = 'working' | 'needs-you' | 'failed' | 'pr-ready' | 'merged' | 'done';

export function trackerStatusOf(state: TaskState): TrackerStatus {
  if (state === 'merged') return 'merged';
  return TASK_STATE_INFO[state].label.replace(/^factory-/, '') as TrackerStatus;
}

export interface Tracker {
  readonly write: boolean;
  withWrite(write: boolean): Tracker;
  triggeredIssues(r: RepoSettings): Promise<TriggeredIssue[]>;
  triggeredAt(r: RepoSettings, key: string, notAfter: Date): Promise<Date | null>;
  issueSnapshot(r: RepoSettings, key: string): Promise<IssueSnapshot>;
  issueFieldValue(r: RepoSettings, key: string, fieldName: string): Promise<string | null>;
  setStatus(r: RepoSettings, key: string, status: TrackerStatus): Promise<void>;
  comment(r: RepoSettings, key: string, body: string): Promise<void>;
  linkTask(r: RepoSettings, key: string, url: string, title: string): Promise<void>;
  movedOutByPerson(r: RepoSettings, key: string, since: Date): Promise<boolean>;
  probeTrigger(r: RepoSettings): Promise<Probe<{ notes: string[] } | null>>;
}
