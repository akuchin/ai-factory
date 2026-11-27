import type { IssueSnapshot } from '../domain/issue';
import type { TriggeredIssue } from '../domain/task';
import { staleStatusLabels, statusLabelColor } from '../domain/status-labels';
import { httpStatus } from '../util';
import type { Tracker, TrackerStatus } from '../tracker/tracker';
import { type GitHubAccess, lastLabeledAt, type RepoSettings, trustedAuthor } from './github';

export class GitHubTracker implements Tracker {
  constructor(private readonly access: GitHubAccess) {}

  withWrite(write: boolean): Tracker {
    return new GitHubTracker(this.access.withWrite(write));
  }

  get write(): boolean {
    return this.access.write;
  }

  async triggeredIssues(r: RepoSettings): Promise<TriggeredIssue[]> {
    const gh = this.access.client(r);
    const items = await gh.paginate(gh.issues.listForRepo, {
      ...this.access.split(r.repo),
      state: 'open',
      labels: r.label,
      per_page: 100,
    });
    return items
      .filter((i) => !i.pull_request)
      .map((i) => ({
        number: i.number,
        title: i.title,
        url: i.html_url,
        author: i.user?.login ?? 'unknown',
        trusted: trustedAuthor(r.authors, i.author_association ?? 'NONE', i.user?.type),
      }));
  }

  async triggeredAt(r: RepoSettings, number: number, notAfter: Date): Promise<Date | null> {
    const gh = this.access.client(r);
    const events = await gh.paginate(gh.issues.listEvents, {
      ...this.access.split(r.repo),
      issue_number: number,
      per_page: 100,
    });
    return lastLabeledAt(events, r.label, notAfter);
  }

  async issueSnapshot(r: RepoSettings, number: number): Promise<IssueSnapshot> {
    const gh = this.access.client(r);
    const { data: issue } = await gh.issues.get({ ...this.access.split(r.repo), issue_number: number });
    const comments = await gh.paginate(gh.issues.listComments, {
      ...this.access.split(r.repo),
      issue_number: number,
      per_page: 100,
    });
    const trusted = comments.filter((c) => trustedAuthor(r.authors, c.author_association, c.user?.type));
    return {
      repo: r.repo,
      number,
      title: issue.title,
      body: issue.body ?? '',
      url: issue.html_url,
      comments: trusted.map((c) => ({
        author: c.user?.login ?? 'unknown',
        body: c.body ?? '',
        createdAt: c.created_at,
      })),
      hiddenComments: comments.length - trusted.length,
      readAt: new Date().toISOString(),
    };
  }

  async setStatus(r: RepoSettings, issueNumber: number, status: TrackerStatus): Promise<void> {
    const label = `factory-${status}`;
    const gh = this.access.client(r);
    const where = { ...this.access.split(r.repo), issue_number: issueNumber };
    const { data: current } = await gh.issues.get(where);
    const names = current.labels.map((l) => (typeof l === 'string' ? l : (l.name ?? '')));
    for (const old of staleStatusLabels(names, label)) {
      await gh.issues.removeLabel({ ...where, name: old }).catch((err) => {
        if (httpStatus(err) !== 404) throw err;
      });
    }
    if (names.includes(label)) return;
    try {
      await gh.issues.addLabels({ ...where, labels: [label] });
    } catch (err) {
      if (httpStatus(err) !== 422 && httpStatus(err) !== 404) throw err;
      await this.ensureLabel(r, label);
      await gh.issues.addLabels({ ...where, labels: [label] });
    }
  }

  private async ensureLabel(r: RepoSettings, name: string): Promise<void> {
    const color = statusLabelColor(name);
    await this.access
      .client(r)
      .issues.createLabel({
        ...this.access.split(r.repo),
        name,
        color,
        description: 'Status of the AI Factory task',
      })
      .catch((err) => {
        if (httpStatus(err) !== 422) throw err;
      });
  }

  async comment(r: RepoSettings, issueNumber: number, body: string): Promise<void> {
    await this.access.client(r).issues.createComment({
      ...this.access.split(r.repo),
      issue_number: issueNumber,
      body,
    });
  }

  probeTrigger(r: RepoSettings) {
    return this.access.probe(async () => {
      await this.access.client(r).issues.getLabel({ ...this.access.split(r.repo), name: r.label });
      return null;
    });
  }
}
