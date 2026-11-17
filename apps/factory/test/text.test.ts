import { describe, expect, it } from 'vitest';
import { PROTECTED_DIRS, shortSha, TASK_STATE_INFO, TASK_STATES } from '@ai-factory/shared';
import { clip, describeToolInput, roundUsd } from '../src/agent/text';
import { envNotSetMessage, requireEnv } from '../src/env';
import { originRef } from '../src/git/mirror';
import { GitHubTokens } from '../src/github/auth';
import { GitHubClient } from '../src/github/github';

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
    const gh = new GitHubClient(true, new GitHubTokens({}));
    const fake = { issues: { createLabel: async (p: { name: string; color: string }) => void created.push(p) } };
    (gh as unknown as { client: () => unknown }).client = () => fake;
    const ensure = (name: string) =>
      (gh as unknown as { ensureLabel: (r: unknown, n: string) => Promise<void> }).ensureLabel(
        { repo: 'o/n', auth: { kind: 'token' as const, tokenEnv: 'T' }, label: 'l' },
        name,
      );
    await ensure('factory-failed');
    await ensure('other');
    expect(created.map((c) => c.color)).toEqual(['d73a4a', 'c5def5']);
  });
});
