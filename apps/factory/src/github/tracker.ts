import type { IssueSnapshot } from '../domain/issue';
import { githubIssueRef, type TriggeredIssue } from '../domain/task';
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
        ...githubIssueRef(i.number, i.title, i.html_url),
        author: i.user?.login ?? 'unknown',
        trusted: trustedAuthor(r.authors, i.author_association ?? 'NONE', i.user?.type),
      }));
  }

  async triggeredAt(r: RepoSettings, key: string, notAfter: Date): Promise<Date | null> {
    const gh = this.access.client(r);
    const events = await gh.paginate(gh.issues.listEvents, {
      ...this.access.split(r.repo),
      issue_number: Number(key),
      per_page: 100,
    });
    return lastLabeledAt(events, r.label, notAfter);
  }

  async issueSnapshot(r: RepoSettings, key: string): Promise<IssueSnapshot> {
    const number = Number(key);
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

  async issueFieldValue(r: RepoSettings, key: string, fieldName: string): Promise<string | null> {
    const gh = this.access.client(r);
    const [org] = r.repo.split('/');
    const fields: { id: number; name: string; data_type: string }[] = [];
    for (let page = 1; ; page++) {
      const { data } = await gh.request('GET /orgs/{org}/issue-fields', {
        org: org ?? '',
        per_page: 100,
        page,
        headers: { 'X-GitHub-Api-Version': '2026-03-10' },
      });
      if (!Array.isArray(data)) throw new Error(`GitHub returned invalid issue field metadata for ${org}.`);
      fields.push(...data.filter((field): field is NonNullable<typeof field> => field !== null));
      if (data.length < 100) break;
    }
    const matches = fields.filter((field) => field.name.toLowerCase() === fieldName.toLowerCase());
    if (matches.length !== 1)
      throw new Error(
        matches.length === 0
          ? `The GitHub issue field "${fieldName}" is missing or inaccessible in organization ${org}.`
          : `The GitHub issue field "${fieldName}" is ambiguous in organization ${org}.`,
      );
    const field = matches[0];
    if (field?.data_type !== 'text') throw new Error(`The GitHub issue field "${fieldName}" is not a text field.`);
    const { owner, repo } = this.access.split(r.repo);
    const values: { issue_field_id: number | bigint; data_type: string; value: unknown }[] = [];
    for (let page = 1; ; page++) {
      const { data } = await gh.request('GET /repos/{owner}/{repo}/issues/{issue_number}/issue-field-values', {
        owner,
        repo,
        issue_number: Number(key),
        per_page: 100,
        page,
        headers: { 'X-GitHub-Api-Version': '2026-03-10' },
      });
      if (!Array.isArray(data)) throw new Error(`GitHub returned invalid issue field values for issue ${key}.`);
      values.push(...data);
      if (data.length < 100) break;
    }
    const fieldValues = values.filter((value) => Number(value.issue_field_id) === field.id);
    if (fieldValues.length > 1)
      throw new Error(`GitHub returned more than one value for issue field "${fieldName}" on issue ${key}.`);
    const value = fieldValues[0];
    if (!value) return null;
    if (value.data_type !== 'text' || typeof value.value !== 'string')
      throw new Error(`The GitHub issue field "${fieldName}" on issue ${key} is not a text value.`);
    return value.value;
  }

  async setStatus(r: RepoSettings, key: string, status: TrackerStatus): Promise<void> {
    const issueNumber = Number(key);
    const label = `factory-${status === 'merged' ? 'done' : status}`;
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

  async comment(r: RepoSettings, key: string, body: string): Promise<void> {
    await this.access.client(r).issues.createComment({
      ...this.access.split(r.repo),
      issue_number: Number(key),
      body,
    });
  }

  async linkTask(): Promise<void> {}

  async movedOutByPerson(): Promise<boolean> {
    return false;
  }

  probeTrigger(r: RepoSettings) {
    return this.access.probe(async () => {
      await this.access.client(r).issues.getLabel({ ...this.access.split(r.repo), name: r.label });
      return null;
    });
  }
}
