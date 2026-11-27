import type { IssueSnapshot } from '../domain/issue';
import type { TriggeredIssue } from '../domain/task';
import type { Probe } from '../github/code-host';
import type { RepoSettings } from '../github/github';
import type { Tracker, TrackerStatus } from './tracker';

export class SimulatedTracker implements Tracker {
  constructor(
    private readonly issues: TriggeredIssue[] = [],
    readonly write = true,
    readonly statuses: { repo: string; number: number; status: TrackerStatus }[] = [],
    readonly comments: { repo: string; number: number; body: string }[] = [],
  ) {}

  withWrite(write: boolean): Tracker {
    return new SimulatedTracker(this.issues, write, this.statuses, this.comments);
  }

  async triggeredIssues(): Promise<TriggeredIssue[]> {
    return this.issues;
  }

  async triggeredAt(): Promise<Date | null> {
    return null;
  }

  async issueSnapshot(r: RepoSettings, number: number): Promise<IssueSnapshot> {
    const issue = this.issues.find((i) => i.number === number);
    return {
      repo: r.repo,
      number,
      title: issue?.title ?? '',
      body: '',
      url: issue?.url ?? '',
      comments: this.comments
        .filter((c) => c.repo === r.repo && c.number === number)
        .map((c) => ({ author: 'factory', body: c.body, createdAt: new Date(0).toISOString() })),
      hiddenComments: 0,
      readAt: new Date().toISOString(),
    };
  }

  async setStatus(r: RepoSettings, number: number, status: TrackerStatus): Promise<void> {
    this.statuses.push({ repo: r.repo, number, status });
  }

  async comment(r: RepoSettings, number: number, body: string): Promise<void> {
    this.comments.push({ repo: r.repo, number, body });
  }

  async probeTrigger(): Promise<Probe<null>> {
    return { ok: true, value: null };
  }
}
