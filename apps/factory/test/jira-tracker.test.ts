import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RepoSettings } from '../src/github/github';
import { JiraClient } from '../src/jira/client';
import type { JiraSettings } from '../src/jira/settings';
import { JiraTracker } from '../src/jira/tracker';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/jira/${name}`, import.meta.url), 'utf8'));

interface Sent {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
}

type Answer = unknown | ((sent: Sent) => unknown);
type Routes = Record<string, Answer | { status: number; body: unknown }>;

function fakeJira(routes: Routes, write = true) {
  const sent: Sent[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const entry: Sent = {
      method: init.method ?? 'GET',
      path: pathname + search,
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    sent.push(entry);
    const route = routes[`${entry.method} ${pathname}`] ?? routes[`${entry.method} ${pathname}${search}`];
    if (route === undefined) return new Response(JSON.stringify({ errorMessages: ['no route'] }), { status: 404 });
    const answer = typeof route === 'function' ? route(entry) : route;
    if (answer && typeof answer === 'object' && 'status' in answer && 'body' in answer) {
      return new Response(JSON.stringify(answer.body), { status: Number(answer.status) });
    }
    return answer === null
      ? new Response(null, { status: 204 })
      : new Response(JSON.stringify(answer), { status: 200 });
  };
  const env = { JIRA_EMAIL: 'bot@example.com', JIRA_TOKEN: 'secret-token' };
  const tracker = new JiraTracker(new JiraClient(write, fetchFn, env));
  const writes = () => sent.filter((s) => s.method !== 'GET' && !s.path.includes('/search/jql'));
  return { tracker, sent, writes };
}

const jira: JiraSettings = {
  url: 'https://example.atlassian.net',
  emailEnv: 'JIRA_EMAIL',
  tokenEnv: 'JIRA_TOKEN',
  project: 'PROJ',
  statuses: { trigger: 'AI-FACTORY', review: 'FOR REVIEW', merged: 'ACCEPTANCE' },
};

const settings = (over: Partial<RepoSettings> = {}, j: Partial<JiraSettings> = {}): RepoSettings => ({
  repo: 'org/one',
  auth: { kind: 'token', tokenEnv: 'T' },
  label: 'factory',
  authors: 'trusted',
  jira: { ...jira, ...j },
  ...over,
});

const changelog = { 'GET /rest/api/3/issue/PROJ-1/changelog': fixture('changelog.json') };
const issueRoutes = (over: { status?: string; labels?: string[]; description?: unknown } = {}): Routes => {
  const issue = fixture('issue.json') as { fields: Record<string, unknown> };
  return {
    'GET /rest/api/3/issue/PROJ-1': {
      ...issue,
      fields: {
        ...issue.fields,
        ...(over.description ? { description: over.description } : {}),
        ...(over.status ? { status: { name: over.status } } : {}),
        ...(over.labels ? { labels: over.labels } : {}),
      },
    },
    'GET /rest/api/3/issue/PROJ-1/transitions': fixture('transitions.json'),
    'POST /rest/api/3/issue/PROJ-1/transitions': null,
    'PUT /rest/api/3/issue/PROJ-1': null,
  };
};

describe('JiraTracker.triggeredIssues', () => {
  const searches = (): Routes => {
    let page = 0;
    return {
      'POST /rest/api/3/search/jql': () => fixture(page++ === 0 ? 'search-1.json' : 'search-2.json'),
      'GET /rest/api/3/issue/PROJ-1/changelog': fixture('changelog.json'),
      'GET /rest/api/3/issue/PROJ-2/changelog': { values: [], isLast: true },
    };
  };

  it('sends the JQL with a filter, reads two pages, and maps the issues', async () => {
    const { tracker, sent } = fakeJira(searches());
    const issues = await tracker.triggeredIssues(settings({}, { filter: 'component = Backend' }));
    const searchRequests = sent.filter((s) => s.path === '/rest/api/3/search/jql');
    expect(searchRequests[0]?.body?.jql).toBe('project = "PROJ" AND status = "AI-FACTORY" AND (component = Backend)');
    expect(searchRequests[1]?.body?.nextPageToken).toBe('tok2');
    expect(issues).toEqual([
      {
        tracker: 'jira',
        key: 'PROJ-1',
        number: null,
        title: 'First',
        url: 'https://example.atlassian.net/browse/PROJ-1',
        author: 'Cy Dee',
        trusted: true,
      },
      {
        tracker: 'jira',
        key: 'PROJ-2',
        number: null,
        title: 'Second',
        url: 'https://example.atlassian.net/browse/PROJ-2',
        author: 'unknown',
        trusted: true,
      },
    ]);
  });

  it('sends the JQL with no filter', async () => {
    const { tracker, sent } = fakeJira(searches());
    await tracker.triggeredIssues(settings());
    expect(sent[0]?.body?.jql).toBe('project = "PROJ" AND status = "AI-FACTORY"');
  });

  it('trusts each issue with authors: trusted: Jira decides who can start a task', async () => {
    const { tracker, sent } = fakeJira(searches());
    const issues = await tracker.triggeredIssues(settings());
    expect(issues.map((i) => i.trusted)).toEqual([true, true]);
    expect(sent.some((s) => s.path.includes('/user/groups'))).toBe(false);
  });
});

describe('JiraTracker.triggeredAt', () => {
  it('gives the last trigger time at or before notAfter', async () => {
    const { tracker } = fakeJira(changelog);
    const late = await tracker.triggeredAt(settings(), 'PROJ-1', new Date('2026-02-01T00:00:00Z'));
    expect(late?.toISOString()).toBe('2026-01-04T10:00:00.000Z');
    const early = await tracker.triggeredAt(settings(), 'PROJ-1', new Date('2026-01-03T00:00:00Z'));
    expect(early?.toISOString()).toBe('2026-01-01T10:00:00.000Z');
    expect(await tracker.triggeredAt(settings(), 'PROJ-1', new Date('2025-12-01T00:00:00Z'))).toBeNull();
  });
});

describe('JiraTracker.setStatus', () => {
  it('moves the issue to the review status with the transition by the target name', async () => {
    const { tracker, writes } = fakeJira(issueRoutes({ status: 'In Progress', labels: [] }));
    await tracker.setStatus(settings(), 'PROJ-1', 'pr-ready');
    expect(writes().map((w) => [w.method, w.path, w.body])).toEqual([
      ['POST', '/rest/api/3/issue/PROJ-1/transitions', { transition: { id: '21' } }],
    ]);
  });

  describe('JiraTracker.issueFieldValue', () => {
    it('resolves a named text field and requests its value by field ID', async () => {
      const { tracker, sent } = fakeJira({
        'GET /rest/api/3/field': [{ id: 'customfield_123', name: 'Release branch', schema: { type: 'string' } }],
        'GET /rest/api/3/issue/PROJ-1': { fields: { customfield_123: 'release/candidate' } },
      });
      expect(await tracker.issueFieldValue(settings(), 'PROJ-1', 'Release branch')).toBe('release/candidate');
      expect(sent.map((request) => request.path)).toEqual([
        '/rest/api/3/field',
        '/rest/api/3/issue/PROJ-1?fields=customfield_123',
      ]);
    });

    it('rejects missing, ambiguous, and non-text fields', async () => {
      const field = (name: string, type = 'string', id = 'customfield_123') => ({
        id,
        name,
        schema: { type },
      });
      const value = (fields: unknown[]) =>
        fakeJira({ 'GET /rest/api/3/field': fields }).tracker.issueFieldValue(settings(), 'PROJ-1', 'Release branch');
      await expect(value([])).rejects.toThrow(/missing or inaccessible/);
      await expect(
        value([field('Release branch'), field('release branch', 'string', 'customfield_456')]),
      ).rejects.toThrow(/ambiguous/);
      await expect(value([field('Release branch', 'date')])).rejects.toThrow(/not a text field/);
    });

    it('rejects inaccessible or unavailable issue fields instead of using the default', async () => {
      const metadata = {
        'GET /rest/api/3/field': [{ id: 'customfield_123', name: 'Release branch', schema: { type: 'string' } }],
      };
      const { tracker: forbidden } = fakeJira({
        ...metadata,
        'GET /rest/api/3/issue/PROJ-1': { status: 403, body: { errorMessages: ['Forbidden'] } },
      });
      await expect(forbidden.issueFieldValue(settings(), 'PROJ-1', 'Release branch')).rejects.toThrow(
        /Jira answered 403/,
      );
      const { tracker: missing } = fakeJira({
        ...metadata,
        'GET /rest/api/3/issue/PROJ-1': { fields: {} },
      });
      await expect(missing.issueFieldValue(settings(), 'PROJ-1', 'Release branch')).rejects.toThrow(
        /missing or inaccessible/,
      );
    });
  });

  it('sends no transition when the issue has the status already', async () => {
    const { tracker, writes } = fakeJira(issueRoutes({ status: 'for review', labels: [] }));
    await tracker.setStatus(settings(), 'PROJ-1', 'pr-ready');
    expect(writes()).toEqual([]);
  });

  it('moves to the merged status, and sends nothing when merged is empty', async () => {
    const first = fakeJira(issueRoutes({ status: 'FOR REVIEW', labels: [] }));
    await first.tracker.setStatus(settings(), 'PROJ-1', 'merged');
    expect(first.writes()[0]?.body).toEqual({ transition: { id: '31' } });
    const second = fakeJira(issueRoutes({ status: 'FOR REVIEW', labels: [] }));
    await second.tracker.setStatus(settings({}, { statuses: { ...jira.statuses, merged: '' } }), 'PROJ-1', 'merged');
    expect(second.writes()).toEqual([]);
  });

  it('sends no transition for done, and a round moves the issue back and forth', async () => {
    const done = fakeJira(issueRoutes({ status: 'FOR REVIEW', labels: [] }));
    await done.tracker.setStatus(settings(), 'PROJ-1', 'done');
    expect(done.writes()).toEqual([]);
    let status = 'In Progress';
    const routes = issueRoutes();
    const base = routes['GET /rest/api/3/issue/PROJ-1'] as { fields: Record<string, unknown> };
    routes['GET /rest/api/3/issue/PROJ-1'] = () => ({
      ...base,
      fields: { ...base.fields, status: { name: status }, labels: [] },
    });
    const targets: Record<string, string> = { '11': 'AI-FACTORY', '21': 'FOR REVIEW', '31': 'ACCEPTANCE' };
    routes['POST /rest/api/3/issue/PROJ-1/transitions'] = (sent: Sent) => {
      status = targets[(sent.body?.transition as { id: string } | undefined)?.id ?? ''] ?? status;
      return null;
    };
    const round = fakeJira(routes);
    await round.tracker.setStatus(settings(), 'PROJ-1', 'pr-ready');
    await round.tracker.setStatus(settings(), 'PROJ-1', 'working');
    await round.tracker.setStatus(settings(), 'PROJ-1', 'pr-ready');
    expect(round.writes().map((w) => (w.body?.transition as { id: string } | undefined)?.id)).toEqual([
      '21',
      '11',
      '21',
    ]);
    expect(round.sent.some((s) => s.path.endsWith('/comment'))).toBe(false);
  });

  it('throws with the status name when no transition leads to it', async () => {
    const { tracker } = fakeJira(issueRoutes({ status: 'In Progress', labels: [] }));
    await expect(
      tracker.setStatus(settings({}, { statuses: { ...jira.statuses, review: 'QA' } }), 'PROJ-1', 'pr-ready'),
    ).rejects.toThrow(/"QA"/);
  });

  it('moves a working issue from the review status to the trigger status only', async () => {
    const fromReview = fakeJira(issueRoutes({ status: 'FOR REVIEW', labels: [] }));
    await fromReview.tracker.setStatus(settings(), 'PROJ-1', 'working');
    expect(fromReview.writes()[0]?.body).toEqual({ transition: { id: '11' } });
    const other = fakeJira(issueRoutes({ status: 'AI-FACTORY', labels: [] }));
    await other.tracker.setStatus(settings(), 'PROJ-1', 'working');
    expect(other.writes()).toEqual([]);
  });

  it('adds the label for needs-you and failed, removes the other, and sends no transition', async () => {
    const { tracker, writes } = fakeJira(issueRoutes({ status: 'In Progress', labels: ['factory-failed', 'keep'] }));
    await tracker.setStatus(settings(), 'PROJ-1', 'needs-you');
    expect(writes().map((w) => [w.method, w.body])).toEqual([
      ['PUT', { update: { labels: [{ add: 'factory-needs-you' }, { remove: 'factory-failed' }] } }],
    ]);
  });

  it('sends no label request when the labels are correct', async () => {
    const { tracker, writes } = fakeJira(issueRoutes({ status: 'In Progress', labels: ['factory-failed'] }));
    await tracker.setStatus(settings(), 'PROJ-1', 'failed');
    expect(writes()).toEqual([]);
  });

  it('removes a status label for pr-ready', async () => {
    const { tracker, writes } = fakeJira(issueRoutes({ status: 'In Progress', labels: ['factory-needs-you'] }));
    await tracker.setStatus(settings(), 'PROJ-1', 'pr-ready');
    expect(writes().map((w) => w.method)).toEqual(['PUT', 'POST']);
    expect(writes()[0]?.body).toEqual({ update: { labels: [{ remove: 'factory-needs-you' }] } });
  });
});

describe('JiraTracker.comment and linkTask', () => {
  it('posts an ADF comment that starts with a mention of the trigger person', async () => {
    const { tracker, writes } = fakeJira({ ...changelog, 'POST /rest/api/3/issue/PROJ-1/comment': {} });
    await tracker.comment(settings(), 'PROJ-1', 'Hello **you**');
    const body = writes()[0]?.body?.body as {
      content: { type: string; content?: { type: string; attrs?: unknown }[] }[];
    };
    expect(body.content[0]).toEqual({
      type: 'paragraph',
      content: [{ type: 'mention', attrs: { id: 'acc-2', text: '@Cy Dee' } }],
    });
    expect(body.content[1]?.type).toBe('paragraph');
  });

  it('posts a table after the mention and no raw ADF node', async () => {
    const { tracker, writes } = fakeJira({ ...changelog, 'POST /rest/api/3/issue/PROJ-1/comment': {} });
    await tracker.comment(settings(), 'PROJ-1', '| a | b |\n|---|---|\n| 1 | 2 |\n\n<adf>{"type":"rule"}</adf>');
    const body = writes()[0]?.body?.body as { content: { type: string }[] };
    expect(body.content[0]?.type).toBe('paragraph');
    expect(body.content[1]?.type).toBe('table');
    expect(body.content.some((n) => n.type === 'rule')).toBe(false);
  });

  it('posts a comment with no mention when there is no trigger person', async () => {
    const routes = {
      'GET /rest/api/3/issue/PROJ-1/changelog': { values: [], isLast: true },
      'POST /rest/api/3/issue/PROJ-1/comment': {},
    };
    const { tracker, writes } = fakeJira(routes);
    await tracker.comment(settings(), 'PROJ-1', 'Hello');
    const body = writes()[0]?.body?.body as { content: unknown[] };
    expect(body.content).toHaveLength(1);
  });

  it('posts one remote link with a global ID', async () => {
    const { tracker, writes } = fakeJira({ 'POST /rest/api/3/issue/PROJ-1/remotelink': {} });
    await tracker.linkTask(settings(), 'PROJ-1', 'https://factory.test/tasks/5', 'Task 5');
    expect(writes()).toHaveLength(1);
    expect(writes()[0]?.body).toEqual({
      globalId: 'ai-factory:https://factory.test/tasks/5',
      object: { url: 'https://factory.test/tasks/5', title: 'Task 5' },
    });
  });
});

describe('JiraTracker.issueSnapshot', () => {
  const routes: Routes = {
    ...issueRoutes(),
    'GET /rest/api/3/issue/PROJ-1/comment': fixture('comments.json'),
  };

  it('shows all comments with authors: trusted and with authors: any', async () => {
    for (const authors of ['trusted', 'any'] as const) {
      const snap = await fakeJira(routes).tracker.issueSnapshot(settings({ authors }), 'PROJ-1');
      expect(snap).toMatchObject({
        title: 'Add a login',
        body: 'Make it work.',
        url: 'https://example.atlassian.net/browse/PROJ-1',
        hiddenComments: 0,
      });
      expect(snap.comments).toHaveLength(3);
      expect(snap.comments[0]).toEqual({
        author: 'Ann Lee',
        body: 'Use OAuth.',
        createdAt: '2026-01-05T10:00:00.000+0000',
      });
    }
  });

  it('keeps a branch directive on its own line in the Jira description', async () => {
    const description = {
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Details' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Target:', marks: [{ type: 'strong' }] },
            { type: 'text', text: ' bu-main' },
            { type: 'hardBreak' },
            { type: 'text', text: 'More details' },
          ],
        },
      ],
    };
    const { tracker } = fakeJira({
      ...issueRoutes({ description }),
      'GET /rest/api/3/issue/PROJ-1/comment': fixture('comments.json'),
    });
    const snapshot = await tracker.issueSnapshot(settings(), 'PROJ-1');
    expect(snapshot.plainBody).toBe('Details\nTarget: bu-main\nMore details');
    expect(snapshot.body).toContain('**Target:**');
  });
});

describe('JiraTracker.movedOutByPerson', () => {
  const history = (author: string, from: string, to: string, created: string) => ({
    values: [
      {
        id: '1',
        created,
        author: { accountId: author, displayName: author },
        items: [{ field: 'status', fromString: from, toString: to }],
      },
    ],
    isLast: true,
  });
  const run = (log: unknown, since: string) =>
    fakeJira({
      'GET /rest/api/3/issue/PROJ-1/changelog': log,
      'GET /rest/api/3/myself': fixture('myself.json'),
    }).tracker.movedOutByPerson(settings(), 'PROJ-1', new Date(since));

  it('is true for a person who moves the issue out of the trigger status', async () => {
    expect(
      await run(history('acc-1', 'AI-FACTORY', 'To Do', '2026-01-05T10:00:00.000+0000'), '2026-01-04T00:00:00Z'),
    ).toBe(true);
  });

  it('is false for the factory account', async () => {
    expect(
      await run(history('bot-1', 'AI-FACTORY', 'FOR REVIEW', '2026-01-05T10:00:00.000+0000'), '2026-01-04T00:00:00Z'),
    ).toBe(false);
  });

  it('is false for a change before since and for a move into the trigger status', async () => {
    expect(
      await run(history('acc-1', 'AI-FACTORY', 'To Do', '2026-01-03T10:00:00.000+0000'), '2026-01-04T00:00:00Z'),
    ).toBe(false);
    expect(
      await run(history('acc-1', 'To Do', 'AI-FACTORY', '2026-01-05T10:00:00.000+0000'), '2026-01-04T00:00:00Z'),
    ).toBe(false);
  });
});

describe('JiraTracker.probeTrigger', () => {
  const ok: Routes = {
    'GET /rest/api/3/myself': fixture('myself.json'),
    'GET /rest/api/3/project/PROJ': fixture('project.json'),
    'GET /rest/api/3/project/PROJ/statuses': fixture('project-statuses.json'),
  };
  const withIssues = (fields: Record<string, { required?: boolean; name?: string }> = {}): Routes => ({
    ...ok,
    'POST /rest/api/3/search/jql': { issues: [{ id: '1', key: 'PROJ-1', fields: {} }] },
    'GET /rest/api/3/issue/PROJ-1/transitions?expand=transitions.fields': {
      transitions: [
        { id: '11', name: 'a', to: { name: 'AI-FACTORY' }, fields },
        { id: '21', name: 'b', to: { name: 'FOR REVIEW' }, fields },
        { id: '31', name: 'c', to: { name: 'ACCEPTANCE' }, fields },
      ],
    },
  });

  it('is ok when the login, the project, the statuses, and the transitions work', async () => {
    const { tracker, sent } = fakeJira(withIssues());
    expect(await tracker.probeTrigger(settings())).toEqual({ ok: true, value: null });
    expect(sent.filter((s) => s.path === '/rest/api/3/search/jql').map((s) => s.body?.maxResults)).toEqual([1, 1, 1]);
  });

  it('looks for the sample issue of a transition only in the issues of the filter', async () => {
    const { tracker, sent } = fakeJira(withIssues());
    await tracker.probeTrigger(settings({}, { filter: 'issuetype = "AI-Factory"' }));
    expect(sent.filter((s) => s.path === '/rest/api/3/search/jql').map((s) => s.body?.jql)).toEqual([
      'project = "PROJ" AND status = "AI-FACTORY" AND (issuetype = "AI-Factory")',
      'project = "PROJ" AND status = "FOR REVIEW" AND (issuetype = "AI-Factory")',
      'project = "PROJ" AND status = "FOR REVIEW" AND (issuetype = "AI-Factory")',
    ]);
  });

  it('gives a note for each transition with no issue in the source status', async () => {
    const probe = await fakeJira({ ...ok, 'POST /rest/api/3/search/jql': { issues: [] } }).tracker.probeTrigger(
      settings(),
    );
    expect(probe.ok && probe.value?.notes).toHaveLength(3);
    expect(probe.ok && probe.value?.notes[0]).toContain('"AI-FACTORY"');
  });

  it('fails with the name of a required field', async () => {
    const probe = await fakeJira(withIssues({ f: { required: true, name: 'Resolution' } })).tracker.probeTrigger(
      settings(),
    );
    expect(probe.ok ? '' : probe.message).toContain('Resolution');
  });

  it('fails when no transition leads to the target status', async () => {
    const routes = withIssues();
    routes['GET /rest/api/3/issue/PROJ-1/transitions?expand=transitions.fields'] = { transitions: [] };
    const probe = await fakeJira(routes).tracker.probeTrigger(settings());
    expect(probe.ok ? '' : probe.message).toContain('no transition');
  });

  it('gives the HTTP status of a failed login', async () => {
    const routes = { ...ok, 'GET /rest/api/3/myself': { status: 401, body: fixture('error.json') } };
    const probe = await fakeJira(routes).tracker.probeTrigger(settings());
    expect(probe).toMatchObject({ ok: false, status: 401 });
    expect(probe.ok ? '' : probe.message).toMatch(/login[\s\S]*Bad credentials/);
  });

  it('names the key and the value of a missing status', async () => {
    const probe = await fakeJira(ok).tracker.probeTrigger(
      settings({}, { statuses: { ...jira.statuses, review: 'QA' } }),
    );
    expect(probe.ok ? '' : probe.message).toBe('jira.statuses.review "QA" is not a status of the project PROJ');
  });
});

describe('JiraClient', () => {
  it('sends Basic authentication', async () => {
    const { tracker, sent } = fakeJira({
      'GET /rest/api/3/myself': fixture('myself.json'),
      'GET /rest/api/3/project/PROJ': fixture('project.json'),
      'GET /rest/api/3/project/PROJ/statuses': fixture('project-statuses.json'),
    });
    await tracker.probeTrigger(settings());
    const expected = `Basic ${Buffer.from('bot@example.com:secret-token').toString('base64')}`;
    expect(sent[0]?.headers.Authorization).toBe(expected);
  });

  it('throws an error with the status and the Jira messages', async () => {
    const { tracker } = fakeJira({ 'GET /rest/api/3/issue/PROJ-1': { status: 400, body: fixture('error.json') } });
    await expect(tracker.issueSnapshot(settings(), 'PROJ-1')).rejects.toThrow(/400[\s\S]*Bad credentials/);
  });

  it('names a missing environment variable and not its value', async () => {
    const tracker = new JiraTracker(new JiraClient(true, async () => new Response('{}'), { JIRA_EMAIL: 'x' }));
    const error = await tracker.issueSnapshot(settings(), 'PROJ-1').catch((e: Error) => e);
    expect((error as Error).message).toContain('JIRA_TOKEN');
    expect((error as Error).message).not.toContain('x@');
  });

  it('sends no write request with write: false, and the search still works', async () => {
    const { tracker, sent } = fakeJira(
      {
        ...issueRoutes({ status: 'In Progress', labels: [] }),
        'POST /rest/api/3/search/jql': { issues: [] },
        'POST /rest/api/3/issue/PROJ-1/comment': {},
        'GET /rest/api/3/issue/PROJ-1/changelog': { values: [], isLast: true },
      },
      false,
    );
    expect(tracker.write).toBe(false);
    expect(await tracker.triggeredIssues(settings())).toEqual([]);
    await expect(tracker.setStatus(settings(), 'PROJ-1', 'pr-ready')).rejects.toThrow(/write is off/);
    await expect(tracker.comment(settings(), 'PROJ-1', 'x')).rejects.toThrow(/write is off/);
    expect(sent.filter((s) => s.method !== 'GET' && !s.path.includes('/search/jql'))).toEqual([]);
  });

  it('gives a tracker with another write mode', () => {
    const { tracker } = fakeJira({}, false);
    expect(tracker.write).toBe(false);
    expect(tracker.withWrite(true).write).toBe(true);
  });

  it('refuses a repository with no Jira settings', async () => {
    const { tracker } = fakeJira({});
    await expect(tracker.triggeredIssues({ ...settings(), jira: undefined })).rejects.toThrow(/no Jira settings/);
  });
});
