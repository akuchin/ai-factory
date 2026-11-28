export type TrackerKind = 'github' | 'jira';

export interface IssueIdentity {
  repo: string;
  tracker: TrackerKind;
  issueKey: string;
}

export function issueLabel(t: IssueIdentity, withRepo = true): string {
  if (t.tracker === 'jira') return t.issueKey;
  return withRepo ? `${t.repo}#${t.issueKey}` : `#${t.issueKey}`;
}
