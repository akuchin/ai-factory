import { memoryRunLogs } from './helpers/memory-run-logs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EmitBody, EventSource } from '@ai-factory/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentResult } from '../src/agent/types';
import type { RepoSettings } from '../src/config/repo-settings';
import { Redactor, runLogPath } from '../src/events/log';
import { RunLogWriter } from '../src/events/run-log-writer';
import { FileObjectStore } from '../src/storage/file-store';
import { screenshotKey } from '../src/storage/keys';
import { memoryObjects } from './helpers/memory-objects';
import { removeOldScreenshots } from '../src/startup/screenshot-cleanup';
import type { Deps } from '../src/temporal/deps';
import { epicPrBody, type EpicPrStory } from '../src/temporal/epic-body';
import type { PrIssue } from '../src/github/pr';
import { keepEvidence, screenshotUploader } from '../src/temporal/screenshots';
import { activityEnv, GitEditAgent, recordingGitHub } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';
import { runRow } from './helpers/typed-fakes';

const bytesOf = (text: string) => new TextEncoder().encode(text);
const png = (tag: string) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...bytesOf(tag)]);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const A = png('a');
const FILE_A = `${sha(A)}.png`;

const uploads = () => {
  const rows = new Map<string, string>();
  return {
    url: async (repo: string, hash: string) => rows.get(`${repo} ${hash}`) ?? null,
    save: async (repo: string, hash: string, url: string) => void rows.set(`${repo} ${hash}`, url),
  };
};

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'shots-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const failure = (status: number) => Object.assign(new Error(`status ${status}`), { status });

function deps(o: { maxCount?: number; maxFileMb?: number; codeHost?: object } = {}): Deps {
  return {
    config: { dataDir: dir, screenshots: { maxCount: o.maxCount ?? 2, maxFileMb: o.maxFileMb ?? 1 } },
    redactor: new Redactor(['TOKEN'], { TOKEN: 'very-secret-token' }),
    store: { screenshots: uploads(), runLogs: memoryRunLogs().repo },
    objects: new FileObjectStore(dir),
    codeHost: o.codeHost,
  } as unknown as Deps;
}

async function keep(evidence: string, files: Record<string, Uint8Array>, o: Parameters<typeof deps>[0] = {}) {
  const warnings: string[] = [];
  const outputs = Object.fromEntries(
    Object.entries({ 'evidence.md': bytesOf(evidence), ...files }).map(([k, v]) => [`out/${k}`, v]),
  );
  const text = await keepEvidence(deps(o), {
    taskId: 1,
    role: 'code',
    result: { outputs } as unknown as AgentResult,
    emit: (_source: EventSource, body: EmitBody) => void (body.type === 'log' && warnings.push(body.text)),
  });
  const saved = existsSync(join(dir, 'screenshots', '1')) ? readdirSync(join(dir, 'screenshots', '1')) : [];
  return { text, warnings, saved };
}

describe('the screenshots at the end of a run', () => {
  it.each([
    '![Card](screenshots/a.png)',
    '![Card](./screenshots/a.png)',
    '![Card](/work/out/screenshots/a.png)',
    '![Card](screenshots%2Fa.png)',
    '[![Card](screenshots/a.png)](screenshots/a.png)',
    '![Card][r]\n\n[r]: screenshots/a.png',
  ])('keeps the image of %s', async (evidence) => {
    const r = await keep(evidence, { 'screenshots/a.png': A });
    expect(r.text?.trim()).toBe(`![Card](screenshots/${FILE_A})`);
    expect(r.saved).toEqual([FILE_A]);
    expect(r.warnings).toEqual([]);
  });

  it.each([
    ['', ''],
    ['<p>', '</p>'],
    ['<table><tr><td>', '</td></tr></table>'],
    ['<details><summary>Screens</summary>\n', '\n</details>'],
    ['Text <span>', '</span>'],
  ])('keeps an <img> tag as a tag between %j and %j', async (before, after) => {
    const r = await keep(`${before}<img src="screenshots/a.png" alt="Card">${after}`, { 'screenshots/a.png': A });
    expect(r.text).toBe(`${before}<img src="screenshots/${FILE_A}" alt="Card">${after}`);
    expect(r.saved).toEqual([FILE_A]);
  });

  it('keeps the alternative text of an <img> tag inside its attribute', async () => {
    const r = await keep(`<p><img src="screenshots/a.png" alt='a"><b>'></p>`, { 'screenshots/a.png': A });
    expect(r.text).toBe(`<p><img src="screenshots/${FILE_A}" alt="a&#34;&#62;&#60;b&#62;"></p>`);
  });

  it('writes the name of a failed <img> tag with no live HTML', async () => {
    const r = await keep('<p><img src="screenshots/missing.png" alt="<b>Card</b>"></p>', {});
    expect(r.text).toContain('not found');
    expect(r.text).not.toContain('<b>');
  });

  it.each([
    ['screenshots are off', 'screenshots/a.png', A, { maxCount: 0 }],
    ['path not permitted', 'screenshots/../a.png', A, {}],
    ['path not permitted', '/etc/a.png', A, {}],
    ['not found', 'screenshots/missing.png', A, {}],
    ['wrong type', 'screenshots/a.png', bytesOf('<svg/>'), {}],
    ['file too large', 'screenshots/a.png', A, { maxFileMb: 0.000001 }],
  ] as const)('marks an image with "%s"', async (reason, path, bytes, limits) => {
    const r = await keep(`![Card](${path})`, { 'screenshots/a.png': bytes, 'a.png': A }, limits);
    expect(r.text).toBe(`[Screenshot not available: Card: ${reason}]`);
    expect(r.saved).toEqual([]);
    expect(r.warnings).toEqual([`Screenshot not available: Card: ${reason}`]);
  });

  it('keeps only the first different files up to the limit', async () => {
    const r = await keep(
      '![1](screenshots/a.png) ![again](screenshots/a.png) ![2](screenshots/b.png)',
      { 'screenshots/a.png': A, 'screenshots/b.png': png('b') },
      { maxCount: 1 },
    );
    expect(r.saved).toEqual([FILE_A]);
    expect(r.text).toContain(`![again](screenshots/${FILE_A})`);
    expect(r.text).toContain('[Screenshot not available: 2: too many screenshots]');
  });

  it('keeps no secret in the evidence or in the name of a mark', async () => {
    const r = await keep('very-secret-token ![a](screenshots/very%2Dsecret%2Dtoken.png)', {});
    expect(JSON.stringify([r.text, r.warnings])).not.toContain('very-secret-token');
    expect(r.text).toContain('not found');
  });

  it('marks an image that cannot be written', async () => {
    writeFileSync(join(dir, 'screenshots'), 'a file, not a folder');
    const warnings: string[] = [];
    const text = await keepEvidence(deps(), {
      taskId: 1,
      role: 'qa',
      result: {
        outputs: { 'out/evidence.md': bytesOf('![Card](screenshots/a.png)'), 'out/screenshots/a.png': A },
      } as unknown as AgentResult,
      emit: (_s, body) => void (body.type === 'log' && warnings.push(body.text)),
    });
    expect(text).toBe('[Screenshot not available: Card: cannot be saved]');
    expect(warnings).toHaveLength(1);
  });

  it.each([
    'See ![x](https://example.com/a.png) and ![y](data:image/png;base64,AA) and [doc](docs/a.md).',
    'No image. `![code](screenshots/a.png)`',
  ])('does not change %s', async (evidence) => {
    expect((await keep(evidence, { 'screenshots/a.png': A })).text).toBe(evidence);
  });

  it('leaves no part of an image reference at the cut', async () => {
    const r = await keep(`${'x'.repeat(19_990)}![Card](screenshots/a.png)`, { 'screenshots/a.png': A });
    expect(r.text?.split('\n')[0]).toBe('x'.repeat(19_990));
    expect(r.text).not.toContain('![');
  });
});

describe('the upload of screenshots', () => {
  const repo = (name: string) => ({ repo: name }) as RepoSettings;
  const evidence = `![Card](screenshots/${FILE_A})`;
  const run = { taskId: 1, runId: 'run-1' };

  function host(attachment: () => number | null = () => null) {
    const sent: { way: string; repo: string; bytes: number[] }[] = [];
    return {
      sent,
      codeHost: {
        uploadAttachment: async (r: RepoSettings, f: { bytes: Uint8Array }) => {
          const status = attachment();
          if (status !== null) throw failure(status);
          sent.push({ way: 'attachment', repo: r.repo, bytes: [...f.bytes] });
          return `https://github.com/user-attachments/assets/${sent.length}`;
        },
        commitAsset: async (r: RepoSettings, f: { bytes: Uint8Array; branch: string }) => {
          sent.push({ way: f.branch, repo: r.repo, bytes: [...f.bytes] });
          return `https://github.com/${r.repo}/blob/abc/x.png?raw=true`;
        },
      },
    };
  }

  beforeEach(async () => {
    await keep('![Card](screenshots/a.png)', { 'screenshots/a.png': A });
  });

  it('uploads an image one time for each repository', async () => {
    const h = host();
    const d = deps({ codeHost: h.codeHost });
    for (const name of ['o/a', 'o/a', 'o/b']) await screenshotUploader(d, repo(name), 'factory').publish(run, evidence);
    expect(h.sent.map((s) => s.repo)).toEqual(['o/a', 'o/b']);
    expect(h.sent[0]?.bytes).toEqual([...A]);
  });

  it.each([403, 404, 422])('uses the assets branch after the status %i', async (status) => {
    const h = host(() => status);
    const published = await screenshotUploader(deps({ codeHost: h.codeHost }), repo('o/a'), 'factory').publish(
      run,
      evidence,
    );
    expect(h.sent.map((s) => s.way)).toEqual(['factory/assets']);
    expect(published.text).toBe('![Card](https://github.com/o/a/blob/abc/x.png?raw=true)');
  });

  it.each([429, 500])('marks a failed upload with the status %i and tries again later', async (status) => {
    let fail: number | null = status;
    const h = host(() => fail);
    const d = deps({ codeHost: h.codeHost });
    const first = screenshotUploader(d, repo('o/a'), 'factory');
    expect((await first.publish(run, evidence)).text).toBe('[Screenshot not available: Card: upload failed]');
    expect(first.failed).toBe(1);
    expect(h.sent).toEqual([]);
    expect(existsSync(runLogPath(dir, 1, 'run-1'))).toBe(false);
    expect(await d.store.runLogs.position('run-1')).toBeNull();
    fail = null;
    const next = await screenshotUploader(d, repo('o/a'), 'factory').publish(run, evidence);
    expect(next.text).toContain('user-attachments/assets/1');
  });

  it('adds the warning to a log that is still in the database', async () => {
    const d = deps({ codeHost: host(() => 500).codeHost });
    const writer = new RunLogWriter(d.store.runLogs, { ...run, redactor: new Redactor([]) });
    writer.emit('factory', { type: 'log', level: 'info', text: 'before' });
    await writer.flush();
    await screenshotUploader(d, repo('o/a'), 'factory').publish(run, evidence);
    const stored = await d.store.runLogs.read(run.runId, 1);
    expect(stored.map((c) => c.events).join('')).toContain('Screenshot not available: Card: upload failed');
  });

  it('stops at the time limit', async () => {
    const d = deps({ codeHost: { uploadAttachment: () => new Promise<string>(() => {}) } });
    const published = await screenshotUploader(d, repo('o/a'), 'factory', 20).publish(run, evidence);
    expect(published.text).toBe('[Screenshot not available: Card: time limit]');
  });

  it('gives an <img> tag in an HTML block the address of the upload', async () => {
    const published = await screenshotUploader(deps({ codeHost: host().codeHost }), repo('o/a'), 'factory').publish(
      run,
      `<table><tr><td><img src="screenshots/${FILE_A}" alt="Card"></td></tr></table>`,
    );
    expect(published.text).toMatch(/^<table><tr><td><img src="https:[^"]+" alt="Card"><\/td><\/tr><\/table>$/);
  });

  it('says "upload failed", not "no longer stored", when the store cannot be read', async () => {
    const h = host();
    const failing = {
      ...memoryObjects().store,
      get: async () => {
        throw new Error('access denied');
      },
    };
    const uploader = screenshotUploader(
      { ...deps({ codeHost: h.codeHost }), objects: failing },
      repo('o/a'),
      'factory',
    );
    expect((await uploader.publish(run, evidence)).text).toBe('[Screenshot not available: Card: upload failed]');
    expect(h.sent).toEqual([]);
  });

  it('marks an image whose file is gone', async () => {
    rmSync(join(dir, screenshotKey(1, FILE_A)));
    const h = host();
    const published = await screenshotUploader(deps({ codeHost: h.codeHost }), repo('o/a'), 'factory').publish(
      run,
      evidence,
    );
    expect(published.text).toBe('[Screenshot not available: Card: no longer stored]');
    expect(h.sent).toEqual([]);
  });
});

describe('the screenshots in the PR of a task', () => {
  let env: Awaited<ReturnType<typeof activityEnv>> | null = null;
  afterEach(() => env?.cleanup());

  async function setUp(o: { write?: boolean; failFirstPr?: boolean } = {}) {
    const { github, calls } = recordingGitHub();
    const sent: string[] = [];
    let failPr = o.failFirstPr ?? false;
    env = await activityEnv({
      agents: { 'git-edit': new GitEditAgent({ 'a.txt': 'a' }) },
      pipeline: defaultPipeline('git-edit'),
      github: {
        ...github,
        write: o.write ?? true,
        upsertPullRequest: async (...args: Parameters<typeof github.upsertPullRequest>) => {
          if (failPr) {
            failPr = false;
            throw new Error('PR request failed');
          }
          return github.upsertPullRequest(...args);
        },
        uploadAttachment: async () => {
          sent.push('upload');
          return 'https://github.com/user-attachments/assets/1';
        },
      } as never,
    });
    const file = join(env.config.dataDir, screenshotKey(1, FILE_A));
    const evidence = `![Card](screenshots/${FILE_A})`;
    Object.assign(env.store, { screenshots: uploads() });
    Object.assign(env.store.runs, {
      listRuns: async () => [runRow({ role: 'code', kind: 'agent', state: 'succeeded', evidence })],
    });
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, A);
    env.specs.push({ version: 1, content: '# Spec', mermaidErrors: [] });
    await env.activities.commitSpec({ taskId: 1, version: 1 });
    const open = () => env!.activities.openPullRequest({ taskId: 1, draft: false, findings: [] });
    return { env, calls, sent, open };
  }

  it('puts the address in the body and no local path', async () => {
    const t = await setUp();
    await t.open();
    const body = t.calls.upsertPullRequest[0]!.body;
    expect(body).toContain('![Card](https://github.com/user-attachments/assets/1)');
    expect(body).not.toContain('screenshots/');
  });

  it('uploads nothing again after a failed PR request', async () => {
    const t = await setUp({ failFirstPr: true });
    await expect(t.open()).rejects.toThrow('PR request failed');
    await t.open();
    expect(t.sent).toEqual(['upload']);
    expect(t.calls.upsertPullRequest[0]!.body).toContain('user-attachments/assets/1');
  });

  it('uploads nothing with GitHub writes off', async () => {
    const t = await setUp({ write: false });
    await t.open();
    expect(t.sent).toEqual([]);
  });

  it('uploads nothing after a push conflict', async () => {
    const t = await setUp();
    const runs = t.env.store.runs.listRuns;
    Object.assign(t.env.store.runs, { listRuns: async () => [] });
    await t.open();
    Object.assign(t.env.store.runs, { listRuns: runs });
    const clone = `${t.env.origin}-clone`;
    const who = ['-c', 'user.name=P', '-c', 'user.email=p@example.com'];
    execFileSync('git', ['clone', '-q', '-b', 'factory/1', t.env.origin, clone]);
    execFileSync('git', ['-C', clone, ...who, 'commit', '-q', '--allow-empty', '-m', 'Fix of a person']);
    execFileSync('git', ['-C', clone, 'push', '-q', 'origin', 'factory/1']);
    expect((await t.open()).conflict).toContain('did not push');
    expect(t.sent).toEqual([]);
  });
});

describe('the evidence in the final PR of an epic', () => {
  const base = {
    issue: { tracker: 'github', issueKey: '1', issueNumber: 1, issueUrl: 'u' } as unknown as PrIssue,
    taskUrl: 'https://f.test/tasks/1',
    planSummary: null,
    stories: [] as EpicPrStory[],
  };
  const part = (key: string, size: number) => ({
    heading: key,
    url: `https://f.test/tasks/${key}`,
    parts: [{ title: 'Developer, round 0', text: `${key}-text ${'x'.repeat(size)}` }],
    shots: [`![${key}](https://github.com/user-attachments/assets/${key})`],
  });

  it('has no section with no evidence', () => {
    expect(epicPrBody({ ...base, evidence: [] })).not.toContain('## Evidence');
  });

  it('keeps only screenshots and links in a body that is too long', () => {
    const body = epicPrBody({ ...base, evidence: [part('s1', 40_000), part('s2', 40_000)] });
    expect(body).not.toContain('s1-text');
    expect(body).toContain('assets/s2');
    expect(body).toContain('https://f.test/tasks/s2');
  });

  it('keeps only the link in the last parts when it is still too long', () => {
    const evidence = [part('s1', 500), part('s2', 500)];
    const full = epicPrBody({ ...base, evidence });
    const short = epicPrBody({ ...base, evidence, maxLength: full.length - 1 });
    const body = epicPrBody({ ...base, evidence, maxLength: short.length - 1 });
    expect(body).toContain('assets/s1');
    expect(body).not.toContain('assets/s2');
    expect(body).toContain('https://f.test/tasks/s2');
  });
});

describe('the removal of old screenshots', () => {
  it('removes only the folders of the expired tasks', async () => {
    const objects = new FileObjectStore(dir);
    for (const id of [1, 2]) await objects.put(screenshotKey(id, FILE_A), A);
    let asked: Date | undefined;
    await removeOldScreenshots({
      objects,
      keepDays: 30,
      now: new Date('2026-03-31T00:00:00Z'),
      store: {
        screenshots: {
          expiredTasks: async (_ids: number[], before: Date) => {
            asked = before;
            return [1];
          },
        } as never,
      },
    });
    expect(asked).toEqual(new Date('2026-03-01T00:00:00Z'));
    expect(readdirSync(join(dir, 'screenshots'))).toEqual(['2']);
  });
});
