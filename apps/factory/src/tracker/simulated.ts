import type { IssueSnapshot } from '../domain/issue';
import type { TriggeredIssue } from '../domain/task';
import type { Probe } from '../net/probe';
import type { RepoSettings } from '../config/repo-settings';
import type { AttachmentLinks, Tracker, TrackerStatus } from './tracker';

export class SimulatedTracker implements Tracker {
  constructor(
    private readonly issues: TriggeredIssue[] = [],
    readonly write = true,
    readonly statuses: { repo: string; key: string; status: TrackerStatus }[] = [],
    readonly comments: { repo: string; key: string; body: string }[] = [],
    readonly links: { repo: string; key: string; url: string; title: string }[] = [],
    private readonly movedOut: Set<string> = new Set(),
  ) {}

  withWrite(write: boolean): Tracker {
    return new SimulatedTracker(this.issues, write, this.statuses, this.comments, this.links, this.movedOut);
  }

  async triggeredIssues(): Promise<TriggeredIssue[]> {
    return this.issues;
  }

  async triggeredAt(): Promise<Date | null> {
    return null;
  }

  async attachmentLinks(): Promise<AttachmentLinks> {
    return { links: new Map(), unshown: [] };
  }

  async issueSnapshot(r: RepoSettings, key: string): Promise<IssueSnapshot> {
    const issue = this.issues.find((i) => i.key === key);
    return {
      repo: r.repo,
      number: issue?.number ?? 0,
      title: issue?.title ?? '',
      body: '',
      url: issue?.url ?? '',
      comments: this.comments
        .filter((c) => c.repo === r.repo && c.key === key)
        .map((c) => ({ author: 'factory', body: c.body, createdAt: new Date(0).toISOString() })),
      hiddenComments: 0,
      readAt: new Date().toISOString(),
    };
  }

  async setStatus(r: RepoSettings, key: string, status: TrackerStatus): Promise<void> {
    this.statuses.push({ repo: r.repo, key, status });
  }

  async comment(r: RepoSettings, key: string, body: string): Promise<void> {
    this.comments.push({ repo: r.repo, key, body });
  }

  async linkTask(r: RepoSettings, key: string, url: string, title: string): Promise<void> {
    this.links.push({ repo: r.repo, key, url, title });
  }

  async movedOutByPerson(r: RepoSettings, key: string): Promise<boolean> {
    return this.movedOut.has(`${r.repo}:${key}`);
  }

  async probeTrigger(): Promise<Probe<{ notes: string[] } | null>> {
    return { ok: true, value: null };
  }
}
