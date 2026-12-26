import type { IssueSnapshot } from '../domain/issue';
import type { TriggeredIssue } from '../domain/task';
import type { Probe } from '../net/probe';
import type { RepoSettings } from '../config/repo-settings';
import {
  type AttachmentLink,
  type AttachmentLinks,
  type AttachmentOptions,
  type AttachmentRef,
  JIRA_MEDIA_SCHEME,
  type Tracker,
  type TrackerStatus,
} from '../tracker/tracker';
import { isJiraMediaLocation } from '../net/attachment-download';
import { errorMessage } from '../util';
import { adfToMarkdown, type AdfDoc, markdownToAdf } from './adf';
import { JiraClient, JiraError, type JiraUser } from './client';
import type { JiraSettings } from './settings';

const STATUS_LABELS = ['factory-needs-you', 'factory-failed'];

interface TriggerEvent {
  at: Date;
  user: JiraUser | null;
}

function branchValue(raw: unknown): string[] {
  const option = (raw as { value?: unknown } | null)?.value;
  const text = [raw, option].find((v) => typeof v === 'string');
  const trimmed = typeof text === 'string' ? text.trim() : '';
  return trimmed ? [trimmed] : [];
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const quote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function issuesIn(j: JiraSettings, status: string): string {
  const filter = j.filter?.trim();
  return `project = ${quote(j.project)} AND status = ${quote(status)}${filter ? ` AND (${filter})` : ''}`;
}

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

  private async triggerEvents(j: JiraSettings, key: string): Promise<TriggerEvent[]> {
    const histories = await this.client.changelog(j, key);
    return histories
      .filter((h) => h.items.some((i) => i.field === 'status' && same(i.toString ?? '', j.statuses.trigger)))
      .map((h) => ({ at: new Date(h.created), user: h.author ?? null }))
      .sort((a, b) => a.at.getTime() - b.at.getTime());
  }

  private async lastTrigger(j: JiraSettings, key: string, notAfter?: Date): Promise<TriggerEvent | null> {
    const events = await this.triggerEvents(j, key);
    return events.filter((e) => !notAfter || e.at <= notAfter).at(-1) ?? null;
  }

  async triggeredIssues(r: RepoSettings): Promise<TriggeredIssue[]> {
    const j = jiraOf(r);
    const field = j.branchField ? await this.branchFieldId(j, j.branchField) : null;
    const issues = await this.client.search(
      j,
      issuesIn(j, j.statuses.trigger),
      field ? ['summary', field] : ['summary'],
    );
    const out: TriggeredIssue[] = [];
    for (const issue of issues) {
      const trigger = await this.lastTrigger(j, issue.key);
      out.push({
        tracker: 'jira' as const,
        key: issue.key,
        number: null,
        title: issue.fields.summary ?? '',
        url: `${j.url.replace(/\/+$/, '')}/browse/${issue.key}`,
        author: trigger?.user?.displayName ?? 'unknown',
        trusted: true,
        branchValues: field ? branchValue(issue.fields[field]) : [],
      });
    }
    return out;
  }

  private async branchFieldId(j: JiraSettings, wanted: string): Promise<string> {
    const fields = await this.client.fields(j);
    const found = fields.find((f) => f.id === wanted) ?? fields.find((f) => same(f.name, wanted));
    if (!found) throw new Error(`jira.branchField "${wanted}" is not a field of the Jira site.`);
    return found.id;
  }

  async triggeredAt(r: RepoSettings, key: string, notAfter: Date): Promise<Date | null> {
    return (await this.lastTrigger(jiraOf(r), key, notAfter))?.at ?? null;
  }

  async issueSnapshot(r: RepoSettings, key: string): Promise<IssueSnapshot> {
    const j = jiraOf(r);
    const issue = await this.client.issue(j, key);
    const comments = await this.client.comments(j, key);
    const shown: IssueSnapshot['comments'] = comments.map((c) => ({
      author: c.author?.displayName ?? 'unknown',
      body: adfToMarkdown(c.body),
      createdAt: c.created,
    }));
    return {
      repo: r.repo,
      number: Number(issue.id),
      title: issue.fields.summary ?? '',
      body: adfToMarkdown(issue.fields.description),
      url: `${j.url.replace(/\/+$/, '')}/browse/${issue.key}`,
      comments: shown,
      hiddenComments: 0,
      readAt: new Date().toISOString(),
    };
  }

  async attachmentLinks(
    r: RepoSettings,
    key: string,
    refs: AttachmentRef[],
    signal: AbortSignal,
    options: AttachmentOptions,
  ): Promise<AttachmentLinks> {
    const wanted = refs.filter((a) => a.source.startsWith(JIRA_MEDIA_SCHEME));
    const links = new Map<string, AttachmentLink>(wanted.map((a) => [a.source, { reason: 'not found' }]));
    if (!wanted.length && !options.unshown) return { links, unshown: [] };
    const j = jiraOf(r);
    const open = new Map(wanted.map((a) => [a.source.slice(JIRA_MEDIA_SCHEME.length).toLowerCase(), a.source]));
    const alts = new Set(wanted.map((a) => a.alt));
    const attachments = await this.client.attachments(j, key, signal);
    const located = new Map<string, URL | null>();
    const locate = async (id: string): Promise<URL | null> => {
      const known = located.get(id);
      if (known !== undefined) return known;
      const location = await this.client.attachmentLocation(j, id, signal);
      const usable = location && isJiraMediaLocation(location) ? location : null;
      located.set(id, usable);
      return usable;
    };
    const shown = new Set<string>();
    const named = [...attachments].sort((a, b) => Number(alts.has(b.filename)) - Number(alts.has(a.filename)));
    for (const { id, filename } of named) {
      if (!open.size) break;
      const location = await locate(id);
      if (!location) continue;
      const mediaId = /^\/file\/([^/]+)\/binary$/.exec(location.pathname)?.[1]?.toLowerCase();
      const source = mediaId && open.get(mediaId);
      if (!mediaId || !source) continue;
      links.set(source, { url: location.href, name: filename });
      open.delete(mediaId);
      shown.add(id);
    }
    if (!options.unshown) return { links, unshown: [] };
    const others = attachments.filter((a) => !shown.has(a.id)).sort((a, b) => Number(a.id) - Number(b.id));
    const unshown: AttachmentLinks['unshown'] = [];
    for (const [index, { id, filename }] of others.entries()) {
      if (index >= options.maxCount) {
        unshown.push({ name: filename, link: { reason: 'too many attachments' } });
        continue;
      }
      const location = await locate(id);
      const link: AttachmentLink = location ? { url: location.href, name: filename } : { reason: 'download failed' };
      unshown.push({ name: filename, link });
    }
    return { links, unshown };
  }

  async setStatus(r: RepoSettings, key: string, status: TrackerStatus): Promise<void> {
    const j = jiraOf(r);
    const issue = await this.client.issue(j, key);
    const labels = issue.fields.labels ?? [];
    const wanted = status === 'needs-you' || status === 'failed' ? `factory-${status}` : null;
    const remove = STATUS_LABELS.filter((l) => l !== wanted && labels.includes(l));
    const add = wanted && !labels.includes(wanted) ? [wanted] : [];
    if (add.length > 0 || remove.length > 0) await this.client.updateLabels(j, key, { add, remove });
    const current = issue.fields.status?.name ?? '';
    const target = this.targetStatus(j, status, current);
    if (!target || same(target, current)) return;
    const transitions = await this.client.transitions(j, key);
    const found = transitions.find((t) => same(t.to?.name ?? '', target));
    if (!found) throw new Error(`Jira has no transition to the status "${target}" for issue ${key}.`);
    await this.client.transition(j, key, found.id);
  }

  private targetStatus(j: JiraSettings, status: TrackerStatus, current: string): string | null {
    if (status === 'pr-ready') return j.statuses.review;
    if (status === 'merged') return j.statuses.merged || null;
    if (status === 'working') return same(current, j.statuses.review) ? j.statuses.trigger : null;
    return null;
  }

  async comment(r: RepoSettings, key: string, body: string): Promise<void> {
    const j = jiraOf(r);
    const user = (await this.lastTrigger(j, key))?.user;
    const mention = user
      ? [
          {
            type: 'paragraph',
            content: [{ type: 'mention', attrs: { id: user.accountId, text: `@${user.displayName}` } }],
          },
        ]
      : [];
    const doc: AdfDoc = { type: 'doc', version: 1, content: [...mention, ...markdownToAdf(body).content] };
    await this.client.addComment(j, key, doc);
  }

  async linkTask(r: RepoSettings, key: string, url: string, title: string): Promise<void> {
    await this.client.addRemoteLink(jiraOf(r), key, { globalId: `ai-factory:${url}`, url, title });
  }

  async movedOutByPerson(r: RepoSettings, key: string, since: Date): Promise<boolean> {
    const j = jiraOf(r);
    const moves = (await this.client.changelog(j, key))
      .filter((h) => new Date(h.created) > since)
      .map((h) => ({ at: new Date(h.created), user: h.author, item: h.items.find((i) => i.field === 'status') }))
      .filter((m) => m.item)
      .sort((a, b) => a.at.getTime() - b.at.getTime());
    const last = moves.at(-1);
    if (!last?.item) return false;
    const fromTrigger = same(last.item.fromString ?? '', j.statuses.trigger);
    const toOther = !same(last.item.toString ?? '', j.statuses.trigger);
    if (!fromTrigger || !toOther) return false;
    const self = await this.client.myself(j);
    return last.user?.accountId !== self.accountId;
  }

  private async checkTransition(j: JiraSettings, from: string, to: string): Promise<string | null> {
    const [issue] = await this.client.search(j, issuesIn(j, from), ['summary'], 1);
    if (!issue) return `No issue is in the status "${from}". The transition to "${to}" is not checked.`;
    const transitions = await this.client.transitions(j, issue.key, { fields: true });
    const found = transitions.find((t) => same(t.to?.name ?? '', to));
    if (!found) throw new TransitionProblem(`${issue.key} has no transition from "${from}" to "${to}".`);
    const required = Object.entries(found.fields ?? {})
      .filter(([, f]) => f.required)
      .map(([id, f]) => f.name ?? id);
    if (required.length > 0) {
      throw new TransitionProblem(
        `The transition from "${from}" to "${to}" has a required field: ${required.join(', ')}.`,
      );
    }
    return null;
  }

  async probeTrigger(r: RepoSettings): Promise<Probe<{ notes: string[] } | null>> {
    const j = jiraOf(r);
    let step = 'the Jira login';
    try {
      await this.client.myself(j);
      step = `the project ${j.project}`;
      await this.client.project(j, j.project);
      step = `the statuses of the project ${j.project}`;
      const statuses = await this.client.projectStatuses(j, j.project);
      const wanted: [string, string][] = [
        ['trigger', j.statuses.trigger],
        ['review', j.statuses.review],
        ['merged', j.statuses.merged],
      ];
      for (const [name, value] of wanted) {
        if (name === 'merged' && !value) continue;
        if (!statuses.some((s) => same(s, value))) {
          return {
            ok: false,
            status: undefined,
            message: `jira.statuses.${name} "${value}" is not a status of the project ${j.project}`,
          };
        }
      }
      if (j.branchField) {
        step = 'the branch field';
        await this.branchFieldId(j, j.branchField);
      }
      step = 'the transitions';
      const pairs: [string, string][] = [
        [j.statuses.trigger, j.statuses.review],
        [j.statuses.review, j.statuses.trigger],
        ...(j.statuses.merged ? [[j.statuses.review, j.statuses.merged] as [string, string]] : []),
      ];
      const notes: string[] = [];
      for (const [from, to] of pairs) {
        const note = await this.checkTransition(j, from, to);
        if (note) notes.push(note);
      }
      return { ok: true, value: notes.length > 0 ? { notes } : null };
    } catch (err) {
      if (err instanceof TransitionProblem) return { ok: false, status: undefined, message: err.message };
      const status = err instanceof JiraError ? err.status : undefined;
      return { ok: false, status, message: `Jira failed at ${step}: ${errorMessage(err)}` };
    }
  }
}

class TransitionProblem extends Error {}
