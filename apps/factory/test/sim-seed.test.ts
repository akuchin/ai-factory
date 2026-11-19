import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSimScript } from '../src/agent/sim-script';
import { buildIssue, loadScenarios, parseArgs, selectScenarios } from '../scripts/sim-seed';

const EXPECTED: Record<string, string> = {
  simple: 'plan: task\nspec: ok\ncode: ok\nreview: approve',
  epic: 'plan: epic',
  'spec-questions': 'spec: [questions, ok]',
  'review-rework': 'review: [changes, approve]',
  'review-loop': 'review: [changes]',
  'epic-rework': 'plan: epic\nreview: [changes, approve]',
  'pr-review-code': 'pr: prreview',
  'pr-review-spec': 'pr: prspec',
  'pr-review-reply': 'pr: prreply',
  flaky: 'spec: [fail, ok]\ncode: [fail, ok]\ncheck: [fail, ok]',
};

function tmpCatalog(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'sim-seed-')), 'c.yaml');
  writeFileSync(path, text);
  return path;
}

const ONE = '  - name: a\n    title: t\n    description: d\n    sim: |\n      plan: epic\n';

describe('catalog', () => {
  it('has the ten scenarios with unique names', () => {
    const names = loadScenarios().map((s) => s.name);
    expect(names).toEqual(Object.keys(EXPECTED));
    expect(new Set(names).size).toBe(names.length);
  });

  it('gives the script of the block alone in each issue body', () => {
    for (const s of loadScenarios()) {
      const body = parseSimScript(buildIssue(s, 'x').body);
      const alone = parseSimScript(`\`\`\`sim\n${s.sim}\`\`\`\n`);
      const expected = parseSimScript(`\`\`\`sim\n${EXPECTED[s.name]}\n\`\`\`\n`);
      expect(body.ok, s.name).toBe(true);
      expect(body, s.name).toEqual(alone);
      expect(body, s.name).toEqual(expected);
    }
  });

  it('rejects a duplicate name, a missing field, and an unknown field', () => {
    expect(() => loadScenarios(tmpCatalog(`scenarios:\n${ONE}${ONE}`))).toThrow(/duplicate.*a/);
    expect(() => loadScenarios(tmpCatalog('scenarios:\n  - name: a\n    title: t\n    sim: x\n'))).toThrow(
      /scenario a/,
    );
    expect(() => loadScenarios(tmpCatalog(`scenarios:\n${ONE}    extra: 1\n`))).toThrow(/scenario a/);
  });
});

describe('parseArgs', () => {
  it('needs a valid --repo and a known option', () => {
    expect(() => parseArgs([])).toThrow(/--repo/);
    expect(() => parseArgs(['--repo', 'bad'])).toThrow(/owner\/repo/);
    expect(() => parseArgs(['--repo', 'o/r', '--nope'])).toThrow(/Unknown option: --nope[\s\S]*Usage/);
  });

  it('ignores a lone --, has a default label, and takes names', () => {
    expect(parseArgs(['--', '--repo', 'o/r', 'epic'])).toEqual({
      repo: 'o/r',
      label: 'factory-dev',
      dryRun: false,
      names: ['epic'],
    });
    expect(parseArgs(['--repo', 'o/r', '--label', 'x', '--dry-run']).label).toBe('x');
  });
});

describe('selectScenarios and buildIssue', () => {
  it('names the unknown scenario and the known ones', () => {
    expect(() => selectScenarios(loadScenarios(), ['nope'])).toThrow(/nope.*simple.*flaky/);
  });

  it('keeps the given order', () => {
    expect(selectScenarios(loadScenarios(), ['flaky', 'epic']).map((s) => s.name)).toEqual(['flaky', 'epic']);
  });

  it('builds the title and the body', () => {
    const issue = buildIssue({ name: 'a', title: 'T', description: 'D', sim: 'plan: epic\n' }, 'l');
    expect(issue).toEqual({ title: 'sim: T', label: 'l', body: 'D\n\n```sim\nplan: epic\n```\n' });
  });
});

describe('command', () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'scripts/sim-seed.ts', ...args], {
      encoding: 'utf8',
      env: { PATH: '/nonexistent' },
    });

  it('prints each issue in the dry run without gh', () => {
    const r = run('--dry-run', '--repo', 'o/r');
    expect(r.status).toBe(0);
    expect(r.stdout.match(/^--- sim: /gm)).toHaveLength(10);
  });

  it('exits with 1 for an unknown scenario', () => {
    const r = run('--dry-run', '--repo', 'o/r', 'nope');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/nope/);
  });
});
