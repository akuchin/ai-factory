import { TASK_STATE_INFO, type TaskState } from '@ai-factory/shared';
import type { AttachmentFailure, AttachmentKind } from '../attachments/issue-attachments';
import type { IssueSnapshot } from '../domain/issue';
import type { Task, TriggeredIssue } from '../domain/task';
import type { Probe } from '../net/probe';
import type { RepoSettings } from '../config/repo-settings';

export type TrackerStatus = 'working' | 'needs-you' | 'failed' | 'pr-ready' | 'pr-checks' | 'merged' | 'done';

export function trackerStatusOf(state: TaskState): TrackerStatus {
  if (state === 'merged') return 'merged';
  return TASK_STATE_INFO[state].label.replace(/^factory-/, '') as TrackerStatus;
}

export const JIRA_MEDIA_SCHEME = 'jira-media:';

export interface AttachmentRef {
  source: string;
  alt: string;
  kind: AttachmentKind;
}

export type AttachmentLink = { url: string; name?: string } | { reason: AttachmentFailure };

export interface AttachmentLinks {
  links: Map<string, AttachmentLink>;
  unshown: { name: string; link: AttachmentLink }[];
}

export interface AttachmentOptions {
  unshown: boolean;
  maxCount: number;
}

export interface Tracker {
  attachmentLinks(
    r: RepoSettings,
    key: string,
    refs: AttachmentRef[],
    signal: AbortSignal,
    options: AttachmentOptions,
  ): Promise<AttachmentLinks>;
  readonly write: boolean;
  withWrite(write: boolean): Tracker;
  triggeredIssues(r: RepoSettings): Promise<TriggeredIssue[]>;
  triggeredAt(r: RepoSettings, key: string, notAfter: Date): Promise<Date | null>;
  issueSnapshot(r: RepoSettings, key: string): Promise<IssueSnapshot>;
  setStatus(r: RepoSettings, key: string, status: TrackerStatus): Promise<void>;
  comment(r: RepoSettings, key: string, body: string): Promise<void>;
  linkTask(r: RepoSettings, key: string, url: string, title: string): Promise<void>;
  movedOutByPerson(r: RepoSettings, key: string, since: Date): Promise<boolean>;
  probeTrigger(r: RepoSettings): Promise<Probe<{ notes: string[] } | null>>;
}

export const taskTracker = (tracker: Tracker, task: Task): Tracker =>
  typeof task.githubWrite === 'boolean' ? tracker.withWrite(task.githubWrite) : tracker;
