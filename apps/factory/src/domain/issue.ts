export interface IssueSnapshot {
  repo: string;
  number: number;
  title: string;
  body: string;
  plainBody?: string;
  url: string;
  comments: { author: string; body: string; createdAt: string }[];
  hiddenComments?: number;
  readAt: string;
}
