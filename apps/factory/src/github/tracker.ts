import type { IssueSnapshot } from '../domain/issue';
import { branchValuesFromLabels } from '../domain/branches';
import { githubIssueRef, type TriggeredIssue } from '../domain/task';
import { staleStatusLabels, statusLabelColor } from '../domain/status-labels';
import { httpStatus } from '../util';
import type { AttachmentLink, AttachmentLinks, AttachmentRef, Tracker, TrackerStatus } from '../tracker/tracker';
import { trustedAuthor } from '../code-host/trusted-author';
import type { GitHubAccess } from './github';
import { findHtmlMedia } from '../attachments/issue-attachments';
import { isGitHubAssetSource, isGitHubAttachmentSource } from '../net/attachment-download';
import type { RepoSettings } from '../config/repo-settings';

export function lastLabeledAt(
  events: { event?: string | null; created_at?: string | null; label?: { name?: string | null } | null }[],
  label: string,
  notAfter: Date,
): Date | null {
  let last: Date | null = null;
  for (const e of events) {
    if (e.event !== 'labeled' || e.label?.name !== label || !e.created_at) continue;
    const at = new Date(e.created_at);
    if (at <= notAfter && (!last || at > last)) last = at;
  }
  return last;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function signedLinks(html: string[]): Map<string, string> {
  const links = new Map<string, string>();
  for (const { source, kind } of html.flatMap((h) => findHtmlMedia(h))) {
    const uuid = UUID.exec(source.split('?')[0] ?? '')?.[0];
    if (uuid && isGitHubAttachmentSource(source, kind, '')) links.set(uuid.toLowerCase(), source);
  }
  return links;
}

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
        branchValues: r.branchLabelPrefix
          ? branchValuesFromLabels(
              i.labels.map((l) => (typeof l === 'string' ? l : (l.name ?? ''))),
              r.branchLabelPrefix,
            )
          : [],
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

  async attachmentLinks(
    r: RepoSettings,
    key: string,
    refs: AttachmentRef[],
    signal: AbortSignal,
  ): Promise<AttachmentLinks> {
    const sources = refs.filter((a) => isGitHubAttachmentSource(a.source, a.kind, r.repo)).map((a) => a.source);
    const signed = sources.some(isGitHubAssetSource)
      ? await this.signedAttachments(r, key, signal)
      : new Map<string, string>();
    const links = sources.map((source): [string, AttachmentLink] => {
      const uuid = isGitHubAssetSource(source) ? UUID.exec(source)?.[0].toLowerCase() : undefined;
      return [source, { url: (uuid && signed.get(uuid)) || source }];
    });
    return { links: new Map(links), unshown: [] };
  }

  private async signedAttachments(r: RepoSettings, key: string, signal: AbortSignal): Promise<Map<string, string>> {
    const gh = this.access.client(r);
    const where = { ...this.access.split(r.repo), issue_number: Number(key) };
    const full = { mediaType: { format: 'full' }, request: { signal } };
    const { data: issue } = await gh.issues.get({ ...where, ...full });
    const comments = await gh.paginate(gh.issues.listComments, { ...where, ...full, per_page: 100 });
    const trusted = comments.filter((c) => trustedAuthor(r.authors, c.author_association, c.user?.type));
    return signedLinks([issue, ...trusted].map((x) => x.body_html ?? ''));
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
