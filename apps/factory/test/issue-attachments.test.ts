import { ZERO_USAGE } from '@ai-factory/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentInputs, inputBundle } from '../src/agent/inputs';
import type { Agent, AgentInput, AgentResult, RepositoryInput } from '../src/agent/types';
import type { RepoSettings } from '../src/config/repo-settings';
import type { IssueSnapshot } from '../src/domain/issue';
import { GitHubTokens } from '../src/github/auth';
import { GitHubAccess } from '../src/github/github';
import { GitHubTracker } from '../src/github/tracker';
import { findAttachments, replaceAttachments } from '../src/attachments/issue-attachments';
import { adfToMarkdown } from '../src/jira/adf';
import { JiraClient } from '../src/jira/client';
import { JiraTracker } from '../src/jira/tracker';
import { downloadAttachment } from '../src/net/attachment-download';
import { PromptService } from '../src/prompts/service';
import { attachIssueFiles } from '../src/temporal/issue-attachments';
import { taskIssue } from '../src/temporal/story';
import type { AttachmentLink, AttachmentRef, Tracker } from '../src/tracker/tracker';
import { activityEnv } from './helpers/activities-env';
import { taskRow } from './helpers/typed-fakes';

type Env = Awaited<ReturnType<typeof activityEnv>>;
let env: Env | null = null;
afterEach(() => {
  env?.cleanup();
  env = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...Buffer.from(p, 'latin1')] : p)));
const PNG = bytes([0x89], 'PNG\r\n', [0x1a, 0x0a], 'one');
const JPEG = bytes([0xff, 0xd8, 0xff], 'two');

const UUID_A = 'aaaaaaaa-1111-2222-3333-444444444444';
const UUID_B = 'bbbbbbbb-1111-2222-3333-444444444444';
const UUID_HIDDEN = 'cccccccc-1111-2222-3333-444444444444';
const attachment = (uuid: string) => `https://github.com/user-attachments/assets/${uuid}`;
const hosted = (name: string) => `https://raw.githubusercontent.com/o/r/main/${name}`;

interface Call {
  url: URL;
  init: RequestInit;
  authorization: string | null;
}

function stubFetch(answer: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init, authorization: new Headers(init.headers).get('authorization') });
    return answer(url, init);
  });
  return calls;
}

const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
const file = (content: Uint8Array, headers: Record<string, string> = {}) =>
  new Response(new Uint8Array(content), { headers });
const hang = (init: RequestInit) =>
  new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)));

const snapshot = (body: string, comments: string[] = []): IssueSnapshot => ({
  repo: 'test/demo',
  number: 1,
  title: 'T',
  url: 'https://github.com/test/demo/issues/1',
  body,
  comments: comments.map((c) => ({ author: 'u', createdAt: '2026-01-01', body: c })),
  readAt: '2026-01-01',
});

const LIMITS = { maxCount: 10, maxFileMb: 5, maxTotalMb: 20, maxSeconds: 60 };
const repo = { repo: 'test/demo', auth: { kind: 'token', tokenEnv: 'TOK' }, authors: 'trusted', label: 'factory' };
const jiraRepo = {
  ...repo,
  jira: { url: 'https://x.atlassian.net', emailEnv: 'E', tokenEnv: 'K', project: 'P', statuses: {} },
};

const direct = async (
  issue: IssueSnapshot,
  o: {
    tracker?: Tracker;
    repo?: object;
    limits?: Partial<typeof LIMITS>;
    signal?: AbortSignal;
    task?: Parameters<typeof taskRow>[0];
  } = {},
) => {
  const warnings: string[] = [];
  const tracker =
    o.tracker ??
    ({
      attachmentLinks: async (_r: RepoSettings, _k: string, refs: AttachmentRef[]) => ({
        links: new Map(refs.map((i) => [i.source, { url: i.source }])),
        unshown: [],
      }),
    } as unknown as Tracker);
  const result = await attachIssueFiles(
    { config: { issueAttachments: { ...LIMITS, ...o.limits } } as never, tracker },
    (o.repo ?? repo) as never,
    taskRow(o.task),
    issue,
    (_source, e) => {
      if (e.type === 'log' && e.level === 'warn') warnings.push(e.text);
    },
    o.signal ?? new AbortController().signal,
  );
  return { ...result, warnings };
};

describe('images in the issue text', () => {
  it.each([
    ['inline', '![a](u1) t', '![a](P1) t'],
    ['reference', '![a][r]\n\n[r]: u1', '![a](P1)\n\n[r]: u1'],
    ['img tag', 'x <img alt="a &amp; b" src="u1" width="4"> y', 'x ![a & b](P1) y'],
    ['image in a link', '[![a](u1)](https://l)', '[![a](P1)](https://l)'],
    ['repeated source', '![a](u1)\n![b](u1)', '![a](P1)\n![b](P1)'],
    ['alt with markup', '![a \\] *b*](u1)', '![a \\] *b*](P1)'],
    ['CRLF in a quote and a list', '> ![a](u1)\r\n\r\n- ![b](u1)\r\n', '> ![a](P1)\r\n\r\n- ![b](P1)\r\n'],
  ])('replaces only the image: %s', (_name, text, expected) => {
    const found = findAttachments(text).filter((a) => a.source === 'u1');
    expect(
      replaceAttachments(
        text,
        found.map((attachment) => ({ attachment, result: { path: 'P1', image: true } })),
      ),
    ).toBe(expected);
  });

  it.each([
    ['fenced code', '```\n![a](u1)\n```'],
    ['indented code', '    ![a](u1)'],
    ['inline code', '`![a](u1)` and `<img src="u1">`'],
    ['HTML comment block', '<!--\n![a](u1)\n<img src="u1">\n-->'],
    ['HTML comment in a line', 'x <!-- <img src="u1"> --> y'],
  ])('ignores an image in %s', (_name, text) => {
    expect(findAttachments(text)).toEqual([]);
  });

  it('parses each comment alone and numbers the files in the order of the text', async () => {
    stubFetch((url) => file(url.pathname.endsWith('b') ? JPEG : PNG));
    const r = await direct(snapshot(`\`\`\`\n![x](${hosted('x')})`, [`![a](${hosted('a')})`, `![b](${hosted('b')})`]));
    expect(r.issue.comments.map((c) => c.body)).toEqual([
      '![a](/work/in/attachments/1.png)',
      '![b](/work/in/attachments/2.jpg)',
    ]);
    expect(r.issue.body).toContain(hosted('x'));
  });
});

describe('GitHub images', () => {
  const tracker = () => new GitHubTracker(new GitHubAccess(false, new GitHubTokens({ TOK: 'secret-token' })));
  const signed = (uuid: string) => `https://private-user-images.githubusercontent.com/1/2-${uuid}.png?jwt=SIG&x=1`;
  const html = (...uuids: string[]) => uuids.map((u) => `<img src="${signed(u).replace('&', '&amp;')}">`).join('');
  const json = (data: unknown) => Response.json(data);
  const comment = (uuid: string, association: string) => ({
    body: `![c](${attachment(uuid)})`,
    body_html: html(uuid),
    created_at: '2026-01-01',
    author_association: association,
    user: { login: association, type: 'User' },
  });
  const api = (url: URL): Response | null => {
    if (url.hostname !== 'api.github.com') return null;
    if (url.pathname.endsWith('/comments'))
      return json([comment(UUID_HIDDEN, 'NONE'), comment(UUID_B, 'COLLABORATOR')]);
    return json({
      title: 'T',
      body: `![b](${attachment(UUID_B)}) <img src="${attachment(UUID_A)}" alt="a">`,
      body_html: html(UUID_A, UUID_B),
      html_url: 'https://github.com/test/demo/issues/1',
    });
  };

  it('gives the text and the trusted comments files through the signed links, and no token to the image hosts', async () => {
    const calls = stubFetch((url) => api(url) ?? file(url.pathname.includes(UUID_A) ? JPEG : PNG));
    const t = tracker();
    const issue = await t.issueSnapshot(repo as never, '1');
    const before = calls.length;
    const r = await direct(issue, { tracker: t });
    expect(r.issue.body).toBe('![b](/work/in/attachments/1.png) ![a](/work/in/attachments/2.jpg)');
    expect(r.issue.comments.map((c) => c.body)).toEqual(['![c](/work/in/attachments/1.png)']);
    expect(r.files.map((f) => f.name)).toEqual(['1.png', '2.jpg']);
    const downloads = calls.slice(before).filter((c) => c.url.hostname !== 'api.github.com');
    expect(downloads.map((c) => c.url.href)).toEqual([signed(UUID_B), signed(UUID_A)]);
    expect(downloads.map((c) => [c.authorization, c.init.redirect])).toEqual([
      [null, 'manual'],
      [null, 'manual'],
    ]);
    expect(calls.some((c) => c.url.href.includes(UUID_HIDDEN))).toBe(false);
  });

  it('makes no request for the images of other hosts and leaves their links', async () => {
    const calls = stubFetch(() => file(PNG));
    const issue = snapshot(
      [
        '![a](https://githubusercontent.com.example.org/a.png)',
        '![b](http://raw.githubusercontent.com/b.png)',
        '![c](https://raw.githubusercontent.com:8443/c.png)',
        '![d](https://u:p@raw.githubusercontent.com/d.png)',
        '![e](https://github.com/o/r/raw/main/e.png)',
      ].join('\n'),
    );
    const r = await direct(issue, { tracker: tracker() });
    expect(r.issue).toEqual(issue);
    expect(r).toMatchObject({ total: 0, warnings: [] });
    expect(calls).toEqual([]);
  });
});

describe('Jira images', () => {
  const media = (id: string, alt: string) => ({
    type: 'mediaSingle',
    content: [{ type: 'media', attrs: { type: 'file', id, alt, collection: '' } }],
  });
  const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content });

  it('keeps each media node of the ADF at its place', () => {
    const text = adfToMarkdown(
      doc(
        { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
        media('m-1', 'a[1].png'),
        {
          type: 'paragraph',
          content: [{ type: 'mediaInline', attrs: { type: 'link', id: 'm-2' } }],
        },
        { type: 'mediaGroup', content: [{ type: 'media', attrs: { type: 'external', url: 'https://e/(x).png' } }] },
      ),
    );
    expect(text).toBe('before\n\n![a\\[1\\].png](jira-media:m-1)\n\n![](jira-media:m-2)\n\n![](https://e/%28x%29.png)');
  });

  it('resolves only image attachments of the same issue, and sends the login only to the Jira site', async () => {
    const jiraCalls: string[] = [];
    const jiraFetch = async (url: string, init: RequestInit) => {
      const { pathname, host } = new URL(url);
      jiraCalls.push(host);
      expect(new Headers(init.headers).get('authorization')).toMatch(/^Basic /);
      if (pathname === '/rest/api/3/issue/1')
        return Response.json({
          fields: {
            attachment: [
              { id: '20', filename: 'two.jpg', mimeType: 'image/jpeg' },
              { id: '10', filename: 'one.png', mimeType: 'image/png' },
            ],
          },
        });
      const mediaId = pathname.endsWith('/10') ? 'm-1' : 'm-2';
      return redirect(`https://api.media.atlassian.com/file/${mediaId}/binary?token=SIG`);
    };
    const downloads = stubFetch((url) => file(url.pathname.includes('m-1') ? PNG : JPEG));
    const tracker = new JiraTracker(new JiraClient(false, jiraFetch, { E: 'bot@example.com', K: 'secret' }));
    const issue = snapshot(adfToMarkdown(doc(media('m-1', 'one.png'), media('other', 'x.png'))), [
      `${adfToMarkdown(doc(media('m-2', 'two.jpg')))} typed ![t](jira-media:of-another-issue)`,
    ]);
    const r = await direct(issue, { tracker, repo: jiraRepo });
    expect(r.issue.body).toBe('![one.png](/work/in/attachments/1.png)\n\n[Attachment not available: x.png: not found]');
    expect(r.issue.comments[0]?.body).toBe(
      '![two.jpg](/work/in/attachments/2.jpg) typed [Attachment not available: t: not found]',
    );
    expect(new Set(jiraCalls)).toEqual(new Set(['x.atlassian.net']));
    expect(downloads.map((c) => [c.url.host, c.authorization])).toEqual([
      ['api.media.atlassian.com', null],
      ['api.media.atlassian.com', null],
    ]);
  });
});

describe('the download', () => {
  const get = () =>
    downloadAttachment({
      link: hosted('a'),
      tracker: 'github',
      repo: 'test/demo',
      maxBytes: 1000,
      signal: new AbortController().signal,
    });

  it.each([
    ['png', PNG],
    ['jpg', JPEG],
    ['gif', bytes('GIF89a..')],
    ['webp', bytes('RIFF....WEBP')],
  ])('accepts %s from its first bytes', async (extension, content) => {
    stubFetch(() => file(content, { 'content-type': 'text/html' }));
    expect(await get()).toMatchObject({ extension });
  });

  it.each([
    ['SVG', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['HTML', '<!doctype html>'],
  ])('takes %s with the Content-Type of a PNG, but not as an image', async (_name, content) => {
    stubFetch(() => file(bytes(content), { 'content-type': 'image/png' }));
    expect(await get()).toMatchObject({ extension: '', image: false });
  });

  it.each([
    'https://evil.example/a.png',
    'http://raw.githubusercontent.com/a.png',
    'https://raw.githubusercontent.com:8443/a.png',
  ])('does not follow a redirect to %s', async (target) => {
    const calls = stubFetch((url) => (url.href === hosted('a') ? redirect(target) : file(PNG)));
    expect(await get()).toEqual({ reason: 'host not permitted after a redirect' });
    expect(calls).toHaveLength(1);
  });

  it('follows the redirect of GitHub to its asset bucket, but not more than 3 redirects', async () => {
    const bucket = 'https://github-production-user-asset-6210df.s3.amazonaws.com/a';
    stubFetch((url) => (url.href === hosted('a') ? redirect(bucket) : file(PNG)));
    expect(await get()).toMatchObject({ extension: 'png' });
    const loop = stubFetch(() => redirect(hosted('a')));
    expect(await get()).toEqual({ reason: 'download failed' });
    expect(loop).toHaveLength(4);
  });
});

describe('an image that is not available', () => {
  const images = (...names: string[]) => names.map((n) => `![${n}](${hosted(n)})`).join(' ');
  const MB = 1024 * 1024;
  const png = (size: number) => {
    const out = new Uint8Array(size);
    out.set(PNG);
    return out;
  };

  it.each([
    ['count', { maxCount: 1 }, [20, 20], 'too many attachments'],
    ['size of one image', { maxFileMb: 1, maxCount: 2 }, [20, MB + 1], 'file too large'],
    ['total size', { maxFileMb: 1, maxTotalMb: 1 }, [MB - 100, 200], 'total size limit'],
  ])('keeps the limit of the %s', async (_name, limits, sizes, reason) => {
    stubFetch((url) => file(png(sizes[url.pathname.endsWith('a') ? 0 : 1] ?? 0)));
    const r = await direct(snapshot(images('a', 'b')), { limits });
    expect(r.issue.body).toBe(`![a](/work/in/attachments/1.png) [Attachment not available: b: ${reason}]`);
    expect(r.warnings).toEqual([`Attachment 2 of the issue text is not available: ${reason}.`]);
  });

  it('downloads a smaller image after one that goes over the total size', async () => {
    stubFetch((url) => file(png(url.pathname.endsWith('a') ? MB + 1 : 100)));
    const r = await direct(snapshot(images('a', 'b')), { limits: { maxTotalMb: 1 } });
    expect(r.issue.body).toBe('[Attachment not available: a: total size limit] ![b](/work/in/attachments/1.png)');
  });

  it('turns off the download with maxCount 0', async () => {
    const calls = stubFetch(() => file(PNG));
    const issue = snapshot(images('a'));
    expect((await direct(issue, { limits: { maxCount: 0 } })).issue).toEqual(issue);
    expect(calls).toEqual([]);
  });

  it('stops all downloads at the time limit', async () => {
    vi.useFakeTimers();
    stubFetch((_url, init) => hang(init));
    const pending = direct(snapshot(images('a', 'b')));
    await vi.advanceTimersByTimeAsync(LIMITS.maxSeconds * 1000);
    expect((await pending).issue.body).toBe(
      '[Attachment not available: a: time limit] [Attachment not available: b: time limit]',
    );
  });

  it('marks each image of the tracker when attachmentLinks fails, with no text of the error', async () => {
    const tracker = {
      attachmentLinks: async () => {
        throw new Error('GET https://signed.example/?jwt=SIG failed');
      },
    } as unknown as Tracker;
    const r = await direct(snapshot(`${images('a')} ![o](https://other.example/o.png)`), { tracker });
    expect(r.issue.body).toBe('[Attachment not available: a: download failed] ![o](https://other.example/o.png)');
    expect(r.warnings.join()).not.toContain('SIG');
  });

  it('is not the result of a cancel: the cancel ends the work', async () => {
    const cancel = new AbortController();
    stubFetch((_url, init) => {
      queueMicrotask(() => cancel.abort(new Error('cancelled by the test')));
      return hang(init);
    });
    await expect(direct(snapshot(images('a')), { signal: cancel.signal })).rejects.toThrow('cancelled by the test');
  });
});

describe('images in a run', () => {
  class Capture implements Agent {
    readonly id = 'capture';
    readonly requiredRunnerType = null;
    readonly usesRepository = false;
    readonly defaultImage = 'test/capture';
    input: AgentInput | null = null;
    constructor(readonly usesWorkspaceInputs = true) {}
    modelFor(): string | null {
      return null;
    }
    async run(input: AgentInput): Promise<AgentResult> {
      this.input = input;
      return { outcome: 'succeeded', summary: 's', checkpoint: null, outputs: {}, findings: [], usage: ZERO_USAGE };
    }
  }
  const body = `See ![shot](${hosted('a')}) ![gone](${hosted('b')}?sig=SIG)`;
  const links = vi.fn(async (_r: RepoSettings, _k: string, refs: AttachmentRef[]) => ({
    links: new Map<string, AttachmentLink>(refs.map((i) => [i.source, { url: i.source }])),
    unshown: [],
  }));
  const run = async (agent: Capture, issueBody = body) => {
    links.mockClear();
    env = await activityEnv({ agents: { capture: agent }, issueBody, attachmentLinks: links });
    await env.run(env.stepInput('code', { agent: 'capture' }));
    return env;
  };
  const logs = (t: Env) => t.events(t.runs[0]!.id).flatMap((e) => (e.type === 'log' ? [String(e.text)] : []));
  const bundle = (input: AgentInput) => inputBundle(input, { bundle: PNG, with: [] } as unknown as RepositoryInput);

  it('gives the agent the files and the local paths, and leaves the issue of the run unchanged', async () => {
    stubFetch((url) => (url.pathname.endsWith('a') ? file(PNG) : new Response(null, { status: 404 })));
    const agent = new Capture();
    const t = await run(agent);
    const input = agent.input!;
    expect(input.issue.body).toBe(
      'See ![shot](/work/in/attachments/1.png) [Attachment not available: gone: not found]',
    );
    const files = bundle(input);
    expect(files['in/attachments/1.png']).toEqual(PNG);
    expect(new TextDecoder().decode(files['in/issue.md'])).toContain('/work/in/attachments/1.png');
    expect(agentInputs(files)).toEqual(['issue.md', 'attachments/']);
    expect(logs(t).find((l) => l.startsWith('Input:'))).toContain('issue text, 2 attachments (1 not available)');
    expect(logs(t).join('\n')).not.toContain('SIG');
    expect(t.issue.body).toBe(body);
    expect(t.runs[0]?.state).toBe('succeeded');
  });

  it('lists the folder in the prompt only as one entry', async () => {
    const prompts = await PromptService.create();
    const render = (inputs: string[]) =>
      prompts.render({ role: 'code', branch: 'b', defaultBranch: 'main', round: 0, specBase: null, inputs }).text;
    expect(render(['issue.md', 'attachments/'])).toContain('- /work/in/attachments/: ');
    expect(render(['issue.md'])).not.toContain('/work/in/attachments');
  });

  it('changes nothing for an issue with no attachments', async () => {
    const agent = new Capture();
    const t = await run(agent, 'No pictures.');
    expect(links).not.toHaveBeenCalled();
    expect(agent.input?.issue.body).toBe('No pictures.');
    expect(agentInputs(bundle(agent.input!))).toEqual(['issue.md']);
    expect(logs(t).find((l) => l.startsWith('Input:'))).toMatch(/^Input: issue text, no checkpoint,/);
  });

  it('downloads nothing for an agent with no workspace inputs', async () => {
    const calls = stubFetch(() => file(PNG));
    const agent = new Capture(false);
    await run(agent);
    expect(links).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(agent.input?.issue.body).toBe(body);
  });

  it('ends as cancelled when the run is cancelled during a download', async () => {
    const agent = new Capture();
    env = await activityEnv({ agents: { capture: agent }, issueBody: body, attachmentLinks: links });
    const t = env;
    stubFetch((_url, init) => {
      queueMicrotask(() => t.env.cancel('CANCELLED'));
      return hang(init);
    });
    await t.run(t.stepInput('code', { agent: 'capture' })).catch((err: unknown) => err);
    expect(t.runs[0]?.state).toBe('cancelled');
    expect(agent.input).toBeNull();
  });

  it('gives a story the images of the epic text, not of an epic comment', async () => {
    const calls = stubFetch(() => file(PNG));
    const epic = snapshot(`![e](${hosted('epic')})`, [`![c](${hosted('comment')})`]);
    const story = await taskIssue(
      { tracker: { issueSnapshot: async () => epic } } as never,
      repo as never,
      taskRow({ kind: 'story', story: { key: 's', title: 'S', body: 'Do.', acceptance: [] } as never }),
    );
    const r = await direct(story);
    expect(r.issue.body).toContain('![e](/work/in/attachments/1.png)');
    expect(calls.map((c) => c.url.href)).toEqual([hosted('epic')]);
  });
});

describe('attachments that are not images', () => {
  const PDF = bytes('%PDF-1.7');
  const base = 'https://github.com/user-attachments';
  const tracker = () => new GitHubTracker(new GitHubAccess(false, new GitHubTokens({ TOK: 'secret-token' })));
  const videoSigned = `https://private-user-images.githubusercontent.com/1/2-${UUID_B}.mp4?jwt=SIG`;
  const comment = (body: string, association: string) => ({
    body,
    body_html: '',
    created_at: '2026-01-01',
    author_association: association,
    user: { login: association, type: 'User' },
  });
  const api = (body: string, comments: unknown[]) => (url: URL) => {
    if (url.hostname !== 'api.github.com') return null;
    if (url.pathname.endsWith('/comments')) return Response.json(comments);
    return Response.json({
      title: 'T',
      body,
      body_html: `<video src="${videoSigned}"></video>`,
      html_url: 'https://github.com/test/demo/issues/1',
    });
  };

  it('gives a PDF, a zip, a text file, and a video as files, and not those of a hidden comment', async () => {
    const body = [
      `[spec.pdf](${base}/files/1/spec.pdf) and [x](https://github.com/Test/Demo/files/2/a.ZIP)`,
      `${base}/assets/${UUID_A}`,
      `<video src="${base}/assets/${UUID_B}"></video>`,
    ].join('\n\n');
    const answer = api(body, [
      comment(`log: ${base}/files/3/server.log.`, 'COLLABORATOR'),
      comment(`[h](${base}/files/9/hidden.pdf) ${base}/assets/${UUID_HIDDEN}`, 'NONE'),
    ]);
    const calls = stubFetch((url) => answer(url) ?? file(PDF));
    const t = tracker();
    const r = await direct(await t.issueSnapshot(repo as never, '1'), { tracker: t });
    expect(r.issue.body).toBe(
      [
        '[spec.pdf](/work/in/attachments/1.pdf) and [x](/work/in/attachments/2.zip)',
        '[video](/work/in/attachments/3)',
        '[video](/work/in/attachments/4.mp4)</video>',
      ].join('\n\n'),
    );
    expect(r.issue.comments.map((c) => c.body)).toEqual(['log: [server.log](/work/in/attachments/5.log).']);
    const downloads = calls.filter((c) => c.url.hostname !== 'api.github.com');
    expect(downloads.map((c) => c.url.href)).toContain(videoSigned);
    expect(downloads.filter((c) => c.authorization !== null)).toEqual([]);
    expect(calls.some((c) => c.url.href.includes('hidden') || c.url.href.includes(UUID_HIDDEN))).toBe(false);
  });

  it.each([
    ['code', `\`${base}/files/1/a.pdf\``],
    ['another repository', '[a](https://github.com/o/r/files/1/a.pdf)'],
    ['another host', '[a](https://evil.example/user-attachments/files/1/a.pdf)'],
    ['a usual link to the content host', `[a](${hosted('a.pdf')})`],
  ])('leaves a link in %s with no request and no mark', async (_name, text) => {
    const calls = stubFetch(() => file(PDF));
    const r = await direct(snapshot(text), { tracker: tracker() });
    expect(r.issue.body).toBe(text);
    expect(r.warnings).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('keeps the outer link of an image', async () => {
    stubFetch(() => file(PNG));
    const r = await direct(snapshot(`[![a](${hosted('a')})](${base}/files/1/a.pdf)`));
    expect(r.issue.body).toBe(`[![a](/work/in/attachments/1.png)](${base}/files/1/a.pdf)`);
  });

  it.each([
    ['..%2F..%2Fetc%2Fpasswd', '1'],
    ['a.%2E%2E%2Fx', '1'],
    ['a.abcdefghijk', '1'],
    ['a%2Fb.TXT', '1.txt'],
  ])('makes the file name of %s itself', async (name, expected) => {
    stubFetch(() => file(PDF));
    const r = await direct(snapshot(`[f](${base}/files/1/${name})`));
    expect(r.files.map((f) => f.name)).toEqual([expected]);
  });

  it.each([
    ['404', () => new Response(null, { status: 404 })],
    ['the login page', () => redirect('https://github.com/login?return_to=x')],
  ])('marks a file that needs a sign-in: %s', async (_name, answer) => {
    stubFetch(answer);
    const r = await direct(snapshot(`[a.pdf](${base}/files/1/a.pdf)`));
    expect(r.issue.body).toBe(
      '[Attachment not available: a.pdf: not public: GitHub gives this file only to a signed-in person, or it does not exist]',
    );
  });

  it.each([
    'https://github.com/o/r/files/1/a.pdf',
    'https://github.com/test/demo/raw/main/a',
    'https://evil.example/a',
  ])('does not follow a redirect of a file to %s', async (target) => {
    const calls = stubFetch((url) => (url.href === `${base}/files/1/a.pdf` ? redirect(target) : file(PDF)));
    const r = await direct(snapshot(`[a](${base}/files/1/a.pdf)`));
    expect(r.issue.body).toBe('[Attachment not available: a: host not permitted after a redirect]');
    expect(calls).toHaveLength(1);
  });
});

describe('Jira attachments that are not images', () => {
  const site = (list: { id: string; filename: string }[] | null) => {
    const requests: string[] = [];
    const jiraFetch = async (url: string) => {
      const { pathname } = new URL(url);
      requests.push(pathname);
      if (pathname === '/rest/api/3/issue/1')
        return list ? Response.json({ fields: { attachment: list } }) : new Response(null, { status: 403 });
      return redirect(`https://api.media.atlassian.com/file/m-${pathname.split('/').at(-1)}/binary?token=SIG`);
    };
    const tracker = new JiraTracker(new JiraClient(false, jiraFetch, { E: 'bot@example.com', K: 'secret' }));
    return { tracker, requests };
  };
  const list = [
    { id: '30', filename: 'x\n# H ](u) <b>.log' },
    { id: '10', filename: 'shown.pdf' },
  ];

  it('puts a shown file at its place and the others in the list at the end', async () => {
    stubFetch(() => file(bytes('%PDF')));
    const r = await direct(snapshot('See ![](jira-media:m-10)'), { tracker: site(list).tracker, repo: jiraRepo });
    expect(r.issue.body).toBe('See [shown.pdf](/work/in/attachments/1.pdf)');
    expect(r.unshown).toEqual(['[x \\# H \\]\\(u\\) \\<b\\>.log](/work/in/attachments/2.log)']);
    const agentInput = { issue: r.issue, issueAttachments: r, findings: [] } as unknown as AgentInput;
    const files = inputBundle(agentInput, { bundle: PNG, with: [] } as unknown as RepositoryInput);
    expect(new TextDecoder().decode(files['in/issue.md'])).toContain(`## Attachments\n\nThe text does`);
  });

  it('lists the attachments of an issue with no media in the text', async () => {
    stubFetch(() => file(bytes('log')));
    const r = await direct(snapshot('Text'), { tracker: site([list[1]!]).tracker, repo: jiraRepo });
    expect(r.unshown).toEqual(['[shown.pdf](/work/in/attachments/1.pdf)']);
    expect(r.total).toBe(1);
  });

  it.each([
    ['a story', { task: { kind: 'story' as const } }],
    ['maxCount 0', { limits: { maxCount: 0 } }],
  ])('makes no request for %s', async (_name, options) => {
    const { tracker, requests } = site(list);
    const r = await direct(snapshot('Text'), { tracker, repo: jiraRepo, ...options });
    expect(r).toMatchObject({ unshown: [], total: 0 });
    expect(requests).toEqual([]);
  });

  it('marks a list that cannot be read', async () => {
    const r = await direct(snapshot('Text'), { tracker: site(null).tracker, repo: jiraRepo });
    expect(r.unshown).toEqual(['[Attachment not available: the attachment list of the issue: download failed]']);
    expect(r).toMatchObject({ total: 1, missing: 1 });
  });
});
