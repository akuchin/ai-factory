import type { TrackerKind } from '@ai-factory/shared';

export interface IssueSnapshot {
  repo: string;
  number: number;
  title: string;
  body: string;
  url: string;
  comments: { author: string; body: string; createdAt: string }[];
  hiddenComments?: number;
  readAt: string;
}

export interface IssueRef {
  tracker: TrackerKind;
  key: string;
  number: number | null;
  title: string;
  url: string;
}
