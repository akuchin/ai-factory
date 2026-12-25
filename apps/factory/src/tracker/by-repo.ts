import type { IssueSnapshot } from '../domain/issue';
import type { TriggeredIssue } from '../domain/task';
import type { Probe } from '../net/probe';
import type { RepoSettings } from '../config/repo-settings';
import type { ImageLink, ImageRef, Tracker, TrackerStatus } from './tracker';

export class RepoTracker implements Tracker {
  constructor(
    private readonly github: Tracker,
    private readonly jira: Tracker,
  ) {}

  get write(): boolean {
    return this.github.write;
  }

  withWrite(write: boolean): Tracker {
    return new RepoTracker(this.github.withWrite(write), this.jira.withWrite(write));
  }

  private of(r: RepoSettings): Tracker {
    return r.jira ? this.jira : this.github;
  }

  triggeredIssues(r: RepoSettings): Promise<TriggeredIssue[]> {
    return this.of(r).triggeredIssues(r);
  }

  triggeredAt(r: RepoSettings, key: string, notAfter: Date): Promise<Date | null> {
    return this.of(r).triggeredAt(r, key, notAfter);
  }

  issueSnapshot(r: RepoSettings, key: string): Promise<IssueSnapshot> {
    return this.of(r).issueSnapshot(r, key);
  }

  imageLinks(r: RepoSettings, key: string, images: ImageRef[], signal: AbortSignal): Promise<Map<string, ImageLink>> {
    return this.of(r).imageLinks(r, key, images, signal);
  }

  setStatus(r: RepoSettings, key: string, status: TrackerStatus): Promise<void> {
    return this.of(r).setStatus(r, key, status);
  }

  comment(r: RepoSettings, key: string, body: string): Promise<void> {
    return this.of(r).comment(r, key, body);
  }

  linkTask(r: RepoSettings, key: string, url: string, title: string): Promise<void> {
    return this.of(r).linkTask(r, key, url, title);
  }

  movedOutByPerson(r: RepoSettings, key: string, since: Date): Promise<boolean> {
    return this.of(r).movedOutByPerson(r, key, since);
  }

  probeTrigger(r: RepoSettings): Promise<Probe<{ notes: string[] } | null>> {
    return this.of(r).probeTrigger(r);
  }
}
