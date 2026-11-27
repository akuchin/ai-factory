import type { IssueSnapshot } from '../domain/issue';
import type { TriggeredIssue } from '../domain/task';
import type { Probe } from '../github/code-host';
import type { RepoSettings } from '../github/github';
import type { Tracker, TrackerStatus } from '../tracker/tracker';
import { errorMessage } from '../util';
import { adfToMarkdown, type AdfDoc, markdownToAdf } from './adf';
import { JiraClient, JiraError, type JiraUser } from './client';
import type { JiraSettings } from './settings';

const STATUS_LABELS = ['factory-needs-you', 'factory-failed'];

interface TriggerEvent {
  at: Date;
  user: JiraUser | null;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const quote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function jiraOf(r: RepoSettings): JiraSettings {
  if (!r.jira) throw new Error(`The repository ${r.repo} has no Jira settings.`);
  return r.jira;
}

export class JiraTracker implements Tracker {
  constructor(private readonly client: JiraClient = new JiraClient(false)) {}

  get write(): boolean {
    return this.client.write;
  }

  withWrite(write: boolean): JiraTracker {
    return new JiraTracker(this.client.withWrite(write));
  }

  private async triggerEvents(j: JiraSettings, id: number): Promise<TriggerEvent[]> {
    const histories = await this.client.changelog(j, id);
    return histories
      .filter((h) => h.items.some((i) => i.field === 'status' && same(i.toString ?? '', j.statuses.trigger)))
      .map((h) => ({ at: new Date(h.created), user: h.author ?? null }))
      .sort((a, b) => a.at.getTime() - b.at.getTime());
  }

  private async lastTrigger(j: JiraSettings, id: number, notAfter?: Date): Promise<TriggerEvent | null> {
    const events = await this.triggerEvents(j, id);
    return events.filter((e) => !notAfter || e.at <= notAfter).at(-1) ?? null;
  }

  private groupCheck(j: JiraSettings, authors: RepoSettings['authors']): (accountId: string) => Promise<boolean> {
    const cache = new Map<string, Promise<boolean>>();
    return (accountId) => {
      if (authors === 'any') return Promise.resolve(true);
      let known = cache.get(accountId);
      if (!known) {
        known = this.client
          .userGroups(j, accountId)
          .then((groups) => !!j.group && groups.some((g) => same(g, j.group ?? '')));
        cache.set(accountId, known);
      }
      return known;
    };
  }

  async triggeredIssues(r: RepoSettings): Promise<TriggeredIssue[]> {
    const j = jiraOf(r);
    const filter = j.filter?.trim();
    const jql = `project = ${quote(j.project)} AND status = ${quote(j.statuses.trigger)}${filter ? ` AND (${filter})` : ''}`;
    const issues = await this.client.search(j, jql, ['summary']);
    const inGroup = this.groupCheck(j, r.authors);
    const out: TriggeredIssue[] = [];
    for (const issue of issues) {
      const number = Number(issue.id);
      const trigger = await this.lastTrigger(j, number);
      const trusted = r.authors === 'any' || (!!trigger?.user && (await inGroup(trigger.user.accountId)));
      out.push({
        tracker: 'jira' as const,
        key: issue.key,
        number,
        title: issue.fields.summary ?? '',
        url: `${j.url.replace(/\/+$/, '')}/browse/${issue.key}`,
        author: trigger?.user?.displayName ?? 'unknown',
        trusted,
      });
    }
    return out;
  }

  async triggeredAt(r: RepoSettings, number: number, notAfter: Date): Promise<Date | null> {
    return (await this.lastTrigger(jiraOf(r), number, notAfter))?.at ?? null;
  }

  async issueSnapshot(r: RepoSettings, number: number): Promise<IssueSnapshot> {
    const j = jiraOf(r);
    const issue = await this.client.issue(j, number);
    const comments = await this.client.comments(j, number);
    const inGroup = this.groupCheck(j, r.authors);
    const self = r.authors === 'trusted' ? (await this.client.myself(j)).accountId : null;
    const shown: IssueSnapshot['comments'] = [];
    for (const c of comments) {
      const id = c.author?.accountId;
      const trusted = r.authors === 'any' || (!!id && (id === self || (await inGroup(id))));
      if (trusted) {
        shown.push({
          author: c.author?.displayName ?? 'unknown',
          body: adfToMarkdown(c.body),
          createdAt: c.created,
        });
      }
    }
    return {
      repo: r.repo,
      number,
      title: issue.fields.summary ?? '',
      body: adfToMarkdown(issue.fields.description),
      url: `${j.url.replace(/\/+$/, '')}/browse/${issue.key}`,
      comments: shown,
      hiddenComments: comments.length - shown.length,
      readAt: new Date().toISOString(),
    };
  }

  async setStatus(r: RepoSettings, number: number, status: TrackerStatus): Promise<void> {
    const j = jiraOf(r);
    const issue = await this.client.issue(j, number);
    const labels = issue.fields.labels ?? [];
    const wanted = status === 'needs-you' || status === 'failed' ? `factory-${status}` : null;
    const remove = STATUS_LABELS.filter((l) => l !== wanted && labels.includes(l));
    const add = wanted && !labels.includes(wanted) ? [wanted] : [];
    if (add.length > 0 || remove.length > 0) await this.client.updateLabels(j, number, { add, remove });
    const current = issue.fields.status?.name ?? '';
    const target = this.targetStatus(j, status, current);
    if (!target || same(target, current)) return;
    const transitions = await this.client.transitions(j, number);
    const found = transitions.find((t) => same(t.to?.name ?? '', target));
    if (!found) throw new Error(`Jira has no transition to the status "${target}" for issue ${number}.`);
    await this.client.transition(j, number, found.id);
  }

  private targetStatus(j: JiraSettings, status: TrackerStatus, current: string): string | null {
    if (status === 'pr-ready') return j.statuses.review;
    if (status === 'done') return j.statuses.merged || null;
    if (status === 'working') return same(current, j.statuses.review) ? j.statuses.trigger : null;
    return null;
  }

  async comment(r: RepoSettings, number: number, body: string): Promise<void> {
    const j = jiraOf(r);
    const user = (await this.lastTrigger(j, number))?.user;
    const mention = user
      ? [
          {
            type: 'paragraph',
            content: [{ type: 'mention', attrs: { id: user.accountId, text: `@${user.displayName}` } }],
          },
        ]
      : [];
    const doc: AdfDoc = { type: 'doc', version: 1, content: [...mention, ...markdownToAdf(body).content] };
    await this.client.addComment(j, number, doc);
  }

  async linkTask(r: RepoSettings, number: number, url: string, title: string): Promise<void> {
    await this.client.addRemoteLink(jiraOf(r), number, { globalId: `ai-factory:${url}`, url, title });
  }

  async probeTrigger(r: RepoSettings): Promise<Probe<null>> {
    const j = jiraOf(r);
    let step = 'the Jira login';
    try {
      await this.client.myself(j);
      step = `the project ${j.project}`;
      await this.client.project(j, j.project);
      step = `the statuses of the project ${j.project}`;
      const statuses = await this.client.projectStatuses(j, j.project);
      if (!statuses.some((s) => same(s, j.statuses.trigger))) {
        return {
          ok: false,
          status: undefined,
          message: `The project ${j.project} has no status "${j.statuses.trigger}".`,
        };
      }
      return { ok: true, value: null };
    } catch (err) {
      const status = err instanceof JiraError ? err.status : undefined;
      return { ok: false, status, message: `Jira failed at ${step}: ${errorMessage(err)}` };
    }
  }
}
