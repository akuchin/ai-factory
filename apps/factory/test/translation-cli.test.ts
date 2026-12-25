import { translatorFor } from '../src/translation/select';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { textHash } from '@ai-factory/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FACTORY_PROMPTS_DIR } from '../src/prompts/source';
import { ClaudeCliTranslator } from '../src/translation/cli/claude';
import { CopilotCliTranslator } from '../src/translation/cli/copilot';
import { OpenCodeTranslator } from '../src/translation/cli/opencode';
import type { CliTools } from '../src/translation/cli/tools';
import { translateVersion } from '../src/translation/service';
import type { TranslationItem } from '../src/translation/types';
import { cliConfig, fakeDocker } from './helpers/translation-cli';

const ORIGINAL_PATH = process.env.PATH;
afterEach(() => {
  process.env.PATH = ORIGINAL_PATH;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const removed: string[] = [];
const tools: CliTools = {
  install: async (runId) => ({ volume: `${runId}-tools`, env: { PATH: '/opt/mise/cli/bin:/usr/bin' } }),
  remove: async (runId) => void removed.push(runId),
};

const items: TranslationItem[] = [
  { hash: 'h1', kind: 'paragraph', text: 'The runner starts.' },
  { hash: 'h2', kind: 'paragraph', text: 'A pull request.' },
  { hash: 'h3', kind: 'heading', text: '## Goal' },
];
const TOKEN = 'secret-token-value';
const claude = (
  env: NodeJS.ProcessEnv = { CLAUDE_CODE_OAUTH_TOKEN: TOKEN },
  tweak?: (c: ReturnType<typeof cliConfig>) => void,
) => {
  const c = cliConfig('claude-code');
  tweak?.(c);
  return new ClaudeCliTranslator(c.claude['claude-code'], c.translation, tools, env);
};
const copilot = (env: NodeJS.ProcessEnv) => {
  const c = cliConfig('copilot-cli');
  return new CopilotCliTranslator(c.copilot['copilot-cli'], c.translation, tools, env);
};
const opencode = (env: NodeJS.ProcessEnv) => {
  const c = cliConfig('opencode');
  return new OpenCodeTranslator(c.opencode.opencode, c.translation, tools, env);
};
const claudeOut = (result: unknown, extra: object = {}) =>
  JSON.stringify({ is_error: false, result, total_cost_usd: 0.01, ...extra });
const list = (...e: unknown[]) => JSON.stringify(e);

describe('CLI translators', () => {
  it('runs the Claude command with the credential by name only', async () => {
    const d = fakeDocker({ stdout: claudeOut(list({ hash: 'h1', text: 'Раннер стартует.' })) });
    const t = claude();
    const r = await t.translateBlocks('ru', items);
    expect(r).toEqual([{ hash: 'h1', text: 'Раннер стартует.' }]);
    const args = d.calls()[0] ?? [];
    expect(args[0]).toBe('run');
    expect(args).toEqual(expect.arrayContaining(['--rm', '-i', '--init', '--pull=missing']));
    expect(args.some((a) => a.startsWith('factory-translate-'))).toBe(true);
    expect(args).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(args).toContain('base-img:1');
    expect(args[args.indexOf('--model') + 1]).toBe('haiku');
    expect(args).toContain('--max-budget-usd');
    expect(args).not.toContain('--dangerously-skip-permissions');
    expect(args.join(' ')).not.toContain(TOKEN);
    expect(d.env()).toContain(`CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}`);
    expect(t.model).toBe('claude-code:haiku');
  });

  it('runs the CLI from the tools of its own volume, and removes them after a success and a failure', async () => {
    const d = fakeDocker({ stdout: claudeOut('[]') });
    await claude().translateBlocks('ru', items);
    const args = d.calls()[0] ?? [];
    const name = args[args.indexOf('--name') + 1];
    expect(args).toContain(`${name}-tools:/opt/mise`);
    expect(args).toContain('PATH=/opt/mise/cli/bin:/usr/bin');
    expect(removed.at(-1)).toBe(name);
    const before = removed.length;
    fakeDocker({ exit: 3 });
    await expect(claude().translateBlocks('ru', items)).rejects.toThrow(/exit code 3/);
    expect(removed).toHaveLength(before + 1);
  });

  it('starts no container with the credential when the installation fails', async () => {
    const d = fakeDocker({ stdout: claudeOut('[]') });
    const c = cliConfig('claude-code');
    const broken = { ...tools, install: async () => Promise.reject(new Error('no lock')) };
    const t = new ClaudeCliTranslator(c.claude['claude-code'], c.translation, broken, {
      CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
    });
    await expect(t.translateBlocks('ru', items)).rejects.toThrow('no lock');
    expect(d.calls()[0]).toEqual([]);
  });

  it('has no --model and a short model name when the model is empty', async () => {
    const d = fakeDocker({ stdout: claudeOut('[]') });
    const t = claude(undefined, (c) => {
      c.claude['claude-code'].models.light = '';
    });
    await t.translateBlocks('ru', items);
    expect(d.calls()[0]).not.toContain('--model');
    expect(t.model).toBe('claude-code');
  });

  it('gives the Copilot token as COPILOT_GITHUB_TOKEN from the second variable', async () => {
    const lines = [
      JSON.stringify({ type: 'assistant.message', data: { content: list({ hash: 'h1', text: 'x' }) } }),
      JSON.stringify({ type: 'result', exitCode: 0 }),
    ].join('\n');
    const d = fakeDocker({ stdout: lines });
    const t = copilot({ COPILOT_TOKEN_B: TOKEN });
    expect(await t.translateBlocks('ru', items)).toEqual([{ hash: 'h1', text: 'x' }]);
    const args = d.calls()[0] ?? [];
    expect(args).toContain('COPILOT_GITHUB_TOKEN');
    expect(args).toContain('--max-ai-credits');
    expect(args[args.indexOf('--model') + 1]).toBe('gpt-light');
    expect(args).not.toContain('--yolo');
    expect(d.env()).toContain(`COPILOT_GITHUB_TOKEN=${TOKEN}`);
    expect(t.model).toBe('copilot-cli:gpt-light');
  });

  it('fails before docker starts when no credential is set', async () => {
    const d = fakeDocker({ stdout: '[]' });
    await expect(claude({}).translateBlocks('ru', items)).rejects.toThrow(/CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_API_KEY/);
    expect(d.calls()[0]).toEqual([]);
  });

  it('sends the prompt, the glossary, and the JSON list in stdin', async () => {
    const d = fakeDocker({ stdout: claudeOut('[]') });
    await claude().translateBlocks('ru', items);
    const stdin = d.stdin();
    const prompt = readFileSync(join(FACTORY_PROMPTS_DIR, 'translate.md'), 'utf8').trim();
    expect(stdin.startsWith(prompt)).toBe(true);
    expect(stdin).toContain('Target language: ru');
    expect(stdin).toContain('pull request, runner');
    expect(stdin).toContain(JSON.stringify(items));
  });

  it('keeps only valid elements and accepts a fenced list', async () => {
    const answer = list(
      { hash: 'h1', text: 'a' },
      { hash: 'h1', text: 'dup' },
      { hash: 'zzz', text: 'unknown' },
      { hash: 'h2', text: 5 },
      'junk',
      { hash: 'h3', text: '## Цель' },
    );
    fakeDocker({ stdout: claudeOut(`\`\`\`json\n${answer}\n\`\`\``) });
    expect(await claude().translateBlocks('ru', items)).toEqual([
      { hash: 'h1', text: 'a' },
      { hash: 'h3', text: '## Цель' },
    ]);
  });

  it('fails on text around the list and on is_error', async () => {
    fakeDocker({ stdout: claudeOut(`Here: ${list({ hash: 'h1', text: 'a' })}`) });
    await expect(claude().translateBlocks('ru', items)).rejects.toThrow('The translator answer is not a JSON list.');
    fakeDocker({ stdout: claudeOut('[]', { is_error: true }) });
    await expect(claude().translateBlocks('ru', items)).rejects.toThrow(/error/);
  });

  it('gives all the set OpenCode keys by name and reads the answer', async () => {
    const lines = [
      JSON.stringify({ type: 'text', part: { text: list({ hash: 'h1', text: 'x' }) } }),
      JSON.stringify({ type: 'step_finish', part: { reason: 'stop', cost: 0.01, tokens: {} } }),
    ].join('\n');
    const d = fakeDocker({ stdout: lines });
    const t = opencode({ OC_KEY_A: TOKEN, OC_KEY_B: '', OC_KEY_C: 'other-secret' });
    expect(await t.translateBlocks('ru', items)).toEqual([{ hash: 'h1', text: 'x' }]);
    const args = d.calls()[0] ?? [];
    const envNames = args.flatMap((a, i) => (a === '--env' ? [args[i + 1]] : [])).filter((n) => !n?.includes('='));
    expect(envNames).toEqual(['OC_KEY_A', 'OC_KEY_C']);
    expect(args).toContain('OPENCODE_CONFIG_CONTENT={"autoupdate":false,"share":"disabled"}');
    expect(args[args.indexOf('--model') + 1]).toBe('p/light');
    expect(args).not.toContain('--auto');
    expect(args.join(' ')).not.toContain(TOKEN);
    expect(d.env()).toContain(`OC_KEY_A=${TOKEN}`);
    expect(d.env()).toContain('OC_KEY_C=other-secret');
    expect(t.model).toBe('opencode:p/light');
  });

  it('fails when the OpenCode answer has an error', async () => {
    fakeDocker({ stdout: JSON.stringify({ type: 'error', error: { data: { message: 'bad key' } } }) });
    await expect(opencode({ OC_KEY_A: TOKEN }).translateBlocks('ru', items)).rejects.toThrow(/bad key/);
  });

  it('warns about a cost above the limit and keeps the Copilot result', async () => {
    const lines = [
      JSON.stringify({ type: 'assistant.message', data: { content: list({ hash: 'h1', text: 'x' }) } }),
      JSON.stringify({ type: 'session.usage_checkpoint', data: { totalNanoAiu: 1e11 } }),
      JSON.stringify({ type: 'assistant.message', data: { content: list({ hash: 'h2', text: 'last' }) } }),
      JSON.stringify({ type: 'result', exitCode: 0 }),
    ].join('\n');
    fakeDocker({ stdout: lines });
    const warn = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await copilot({ COPILOT_TOKEN_A: TOKEN }).translateBlocks('ru', items)).toEqual([
      { hash: 'h2', text: 'last' },
    ]);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('above the limit'))).toBe(true);
  });

  it('translates a comment, and fails with an empty array', async () => {
    const d = fakeDocker({ stdout: claudeOut(list({ hash: 'comment', text: 'Привет' })) });
    expect(await claude().translateComment('Hello', 'en', 'ru')).toBe('Привет');
    expect(d.stdin()).toContain('Translate a comment from en to ru.');
    fakeDocker({ stdout: claudeOut('[]') });
    await expect(claude().translateComment('Hello', 'en', 'ru')).rejects.toThrow(/no translation/);
  });

  it('fails with the stderr tail and without the token', async () => {
    fakeDocker({ exit: 3, stderr: `boom ${TOKEN}` });
    const err = await claude()
      .translateBlocks('ru', items)
      .catch((e: Error) => e);
    expect((err as Error).message).toMatch(/exit code 3: boom/);
    expect((err as Error).message).not.toContain(TOKEN);
  });

  it('stops the docker process and removes its container at the time limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const d = fakeDocker({ hang: true });
    const t = claude(undefined, (c) => {
      c.translation.maxSeconds = 300;
    });
    const error = t.translateBlocks('ru', items).then(
      () => null,
      (e: unknown) => e,
    );
    await vi.waitFor(() => expect(existsSync(join(d.dir, 'ready'))).toBe(true), { timeout: 10_000 });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(String(await error)).toMatch(/300 seconds/);
    const args = d.calls()[0] ?? [];
    const name = args[args.indexOf('--name') + 1];
    const rm = join(d.dir, 'rm.txt');
    await vi.waitFor(() => expect(existsSync(rm)).toBe(true), { timeout: 10_000 });
    expect(readFileSync(rm, 'utf8').trim()).toBe(`rm -f ${name}`);
  }, 15_000);

  it('saves the 2 translations that the answer has, and not the third', async () => {
    const [a, b, c] = ['First one.', 'Second one.', 'Third one.'];
    const hashes = [a, b, c].map((t) => textHash(t));
    fakeDocker({ stdout: claudeOut(list({ hash: hashes[0], text: 'Один.' }, { hash: hashes[1], text: 'Два.' })) });
    const saved: { hash: string; text: string }[] = [];
    const store = {
      spec: {
        getSpecVersion: async () => ({ content: `${a}\n\n${b}\n\n${c}\n`, questions: [] }),
        getTranslations: async () => new Map<string, string>(),
        saveTranslations: async (_l: string, _m: string, rows: { hash: string; text: string }[]) => {
          saved.push(...rows);
        },
      },
      comments: { listComments: async () => [] },
    };
    const known = await translateVersion({ store, translator: claude() } as never, 1, 1, 'ru');
    expect(saved.map((r) => r.hash)).toEqual([hashes[0], hashes[1]]);
    expect(known.has(hashes[2] as string)).toBe(false);
  });
});

describe('a named agent translator', () => {
  it('uses the credential and the image of its own agent', async () => {
    const d = fakeDocker({ stdout: claudeOut('[]') });
    const c = cliConfig('claude-code');
    const t = translatorFor(c, 'team-claude', tools, {
      TEAM_CLAUDE_TOKEN: 'team-secret',
      CLAUDE_CODE_OAUTH_TOKEN: 'owner',
    });
    await t.translateBlocks('ru', items);
    expect(d.calls()[0]).toContain('team-base:1');
    expect(d.env()).toContain('CLAUDE_CODE_OAUTH_TOKEN=team-secret');
    expect(d.env()).not.toContain('owner');
    const missing = translatorFor(c, 'team-claude', tools, { CLAUDE_CODE_OAUTH_TOKEN: 'owner' });
    await expect(missing.translateBlocks('ru', items)).rejects.toThrow('for team-claude: TEAM_CLAUDE_TOKEN.');
  });
});
