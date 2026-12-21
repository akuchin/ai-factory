import { describe, expect, it } from 'vitest';
import { PROTECTED_DIRS, shortSha, TASK_STATE_INFO, TASK_STATES } from '@ai-factory/shared';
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

  it('lists both protected folders', () => {
    expect(PROTECTED_DIRS).toEqual(['.ai-factory/', '.github/workflows/']);
  });
});

describe('label colors', () => {
  it('gives each state a hex color', () => {
    for (const s of TASK_STATES) expect(TASK_STATE_INFO[s].color).toMatch(/^[0-9a-f]{6}$/);
    expect(TASK_STATE_INFO.failed.color).toBe('d73a4a');
    expect(TASK_STATE_INFO.pr_ready.color).toBe('0e8a16');
  });

  it('creates a label with the color of its state, and a default color for an unknown label', async () => {
    const created: { name: string; color: string }[] = [];
    const access = new GitHubAccess(true, new GitHubTokens({}));
    const gh = new GitHubTracker(access);
    const fake = { issues: { createLabel: async (p: { name: string; color: string }) => void created.push(p) } };
    (access as unknown as { client: () => unknown }).client = () => fake;
    const ensure = (name: string) =>
      (gh as unknown as { ensureLabel: (r: unknown, n: string) => Promise<void> }).ensureLabel(
        { repo: 'o/n', auth: { kind: 'token' as const, tokenEnv: 'T' }, label: 'l' },
        name,
      );
    await ensure('factory-failed');
    await ensure('other');
    await ensure('factory-needs-you');
    await ensure('factory-done');
    expect(created.map((c) => c.color)).toEqual(['d73a4a', 'c5def5', 'fbca04', '6f42c1']);
  });

  it('uses the 6 labels and one color for each label', () => {
    const table: Record<string, [string, string]> = {
      queued: ['factory-working', 'c5def5'],
      spec_running: ['factory-working', 'c5def5'],
      coding: ['factory-working', 'c5def5'],
      reviewing: ['factory-working', 'c5def5'],
      spec_review: ['factory-needs-you', 'fbca04'],
      needs_spec_change: ['factory-needs-you', 'fbca04'],
      stopped: ['factory-needs-you', 'fbca04'],
      stories_running: ['factory-working', 'c5def5'],
      epic_blocked: ['factory-needs-you', 'fbca04'],
      failed: ['factory-failed', 'd73a4a'],
      pr_ready: ['factory-pr-ready', '0e8a16'],
      pr_checks: ['factory-pr-checks', 'bfd4f2'],
      merged: ['factory-done', '6f42c1'],
      pr_closed: ['factory-done', '6f42c1'],
      cancelled: ['factory-done', '6f42c1'],
    };
    for (const s of TASK_STATES) expect([TASK_STATE_INFO[s].label, TASK_STATE_INFO[s].color]).toEqual(table[s]);
    expect([...STATUS_LABELS].sort()).toEqual(
      [
        'factory-done',
        'factory-failed',
        'factory-needs-you',
        'factory-pr-checks',
        'factory-pr-ready',
        'factory-working',
      ].sort(),
    );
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
