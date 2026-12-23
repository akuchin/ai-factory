import { describe, expect, it } from 'vitest';
import { shortSha, TASK_STATE_INFO, TASK_STATES } from '@ai-factory/shared';
import { clip, describeToolInput, roundUsd } from '../src/agent/text';
import { envNotSetMessage, requireEnv } from '../src/env';
import { originRef } from '../src/git/mirror';
import { GitHubTokens } from '../src/github/auth';
import { GitHubAccess } from '../src/github/github';
import { GitHubTracker } from '../src/github/tracker';
import { STATUS_LABELS } from '../src/domain/status-labels';

describe('agent text helpers', () => {
  it('keeps a short text and cuts a long text with a note', () => {
    expect(clip('abc', 10)).toBe('abc');
    expect(clip('abcdef', 4)).toBe('abcd\n… (2 more characters)');
  });

  it('describes the input of a tool', () => {
    expect(describeToolInput({ command: 'ls', path: 'x' })).toBe('ls');
    expect(describeToolInput({ file_path: 'a', path: 'b' })).toBe('a');
    expect(describeToolInput({ other: 1 })).toBe('{"other":1}');
    expect(describeToolInput(undefined)).toBe('');
    expect(describeToolInput('text')).toBe('text');
  });

  it('rounds the cost to 4 decimals', () => {
    expect(roundUsd(0.123456)).toBe(0.1235);
  });
});

describe('small shared helpers', () => {
  it('cuts a commit ID to 7 characters', () => {
    expect(shortSha('0123456789')).toBe('0123456');
  });

  it('writes the remote reference of a branch', () => {
    expect(originRef('main')).toBe('refs/remotes/origin/main');
  });

  it('reads a required variable', () => {
    expect(requireEnv({ X: 'v' }, 'X')).toBe('v');
    expect(() => requireEnv({}, 'X')).toThrow('The environment variable X is not set.');
    expect(envNotSetMessage('Y')).toBe('The environment variable Y is not set.');
  });
});

describe('label colors', () => {
  it('gives each state a hex color', () => {
    for (const s of TASK_STATES) expect(TASK_STATE_INFO[s].color).toMatch(/^[0-9a-f]{6}$/);
  });

  it('creates a missing status label with the color of its state and then sets it', async () => {
    const created: { name: string; color: string }[] = [];
    const added: string[][] = [];
    const access = new GitHubAccess(true, new GitHubTokens({}));
    const fake = {
      issues: {
        get: async () => ({ data: { labels: [] } }),
        createLabel: async (p: { name: string; color: string }) => void created.push(p),
        addLabels: async (p: { labels: string[] }) => {
          if (!created.length) throw Object.assign(new Error('Label does not exist'), { status: 422 });
          added.push(p.labels);
        },
      },
    };
    (access as unknown as { client: () => unknown }).client = () => fake;
    const repo = { repo: 'o/n', auth: { kind: 'token' as const, tokenEnv: 'T' }, label: 'l', authors: 'any' as const };
    await new GitHubTracker(access).setStatus(repo, '1', 'failed');
    expect(created).toMatchObject([{ name: 'factory-failed', color: TASK_STATE_INFO.failed.color }]);
    expect(added).toEqual([['factory-failed']]);
  });

  it('uses only the 6 status labels that the repositories have', () => {
    expect([...STATUS_LABELS].sort()).toEqual([
      'factory-done',
      'factory-failed',
      'factory-needs-you',
      'factory-pr-checks',
      'factory-pr-ready',
      'factory-working',
    ]);
  });
});

describe('setStatusLabel', () => {
  const run = async (labels: string[], label: string) => {
    const removed: string[] = [];
    const added: string[][] = [];
    const access = new GitHubAccess(true, new GitHubTokens({}));
    const gh = new GitHubTracker(access);
    const fake = {
      issues: {
        get: async () => ({ data: { labels: labels.map((name) => ({ name })) } }),
        removeLabel: async (p: { name: string }) => void removed.push(p.name),
        addLabels: async (p: { labels: string[] }) => void added.push(p.labels),
      },
    };
    (access as unknown as { client: () => unknown }).client = () => fake;
    await gh.setStatus(
      { repo: 'o/n', auth: { kind: 'token' as const, tokenEnv: 'T' }, label: 'factory', authors: 'trusted' as const },
      '1',
      label.replace(/^factory-/, '') as never,
    );
    return { removed, added };
  };

  it('keeps an old label of the previous scheme', async () => {
    const r = await run(['factory', 'bug', 'factory-coding'], 'factory-working');
    expect(r.removed).toEqual([]);
  });

  it('removes a current status label and keeps other labels', async () => {
    const r = await run(['factory', 'bug', 'factory-needs-you'], 'factory-working');
    expect(r.removed).toEqual(['factory-needs-you']);
    expect(r.added).toEqual([['factory-working']]);
  });

  it('sends no request when the label is set', async () => {
    const r = await run(['factory', 'factory-working'], 'factory-working');
    expect(r.removed).toEqual([]);
    expect(r.added).toEqual([]);
  });
});
