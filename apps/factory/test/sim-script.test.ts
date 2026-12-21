import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SimulatedAgent } from '../src/agent/simulated';
import { formatSimScript, parseSimScript, type SimKey, type SimScript, simOutcome } from '../src/agent/sim-script';
import { simulatedMergeState, simulatedReviewIds } from '../src/github/simulated-pr';
import { simulatedCheck } from '../src/runner/simulated-responder';
import { SimulatedRunner } from '../src/runner/simulated';
import { defaultPipeline } from './helpers/defaults';

function script(text: string): SimScript {
  const r = parseSimScript(text);
  if (!r.ok) throw new Error(r.error);
  return r.script;
}
const block = (...lines: string[]) => `\`\`\`sim\n${lines.join('\n')}\n\`\`\``;

describe('needs_repos', () => {
  it('is accepted in a block and as the marker sim:needsrepos', () => {
    expect(script(block('code: [needs_repos, ok]')).code).toEqual(['needs_repos', 'ok']);
    expect(script('sim:needsrepos').code).toEqual(['needs_repos', 'ok']);
  });
});

describe('parseSimScript', () => {
  it('gives the defaults for a text with no block and no marker (R1, R4)', () => {
    const s = script('Nothing here. sim: text. sim:foo');
    expect(s).toEqual({});
    expect(simOutcome(s, 'plan', 0)).toBe('task');
    expect(simOutcome(s, 'spec', 3)).toBe('ok');
    expect(simOutcome(s, 'code', 0)).toBe('ok');
    expect(simOutcome(s, 'review', 0)).toBe('approve');
    expect(simOutcome(s, 'qa', 0)).toBe('approve');
    expect(simOutcome(s, 'check', 0)).toBe('ok');
    expect(simOutcome(s, 'pr', 0)).toBe('none');
  });

  it('gives the last item when the index is past the end (R4)', () => {
    const s = script(block('review: [changes, changes, approve]'));
    expect([0, 1, 2, 3, 9].map((i) => simOutcome(s, 'review', i))).toEqual([
      'changes',
      'changes',
      'approve',
      'approve',
      'approve',
    ]);
  });

  it('reads each outcome of each key as a value and as a list (R2)', () => {
    const all: Record<SimKey, string[]> = {
      plan: ['task', 'epic', 'bigplan', 'questions'],
      spec: ['ok', 'questions', 'mermaid', 'fail'],
      code: ['ok', 'fail', 'blocked'],
      review: ['approve', 'changes'],
      qa: ['approve', 'changes'],
      check: ['ok', 'fail'],
      ci: ['pass', 'fail', 'pending'],
      pr: ['none', 'prreview', 'prspec', 'prreply'],
      merge: ['clean', 'dirty'],
    };
    for (const [key, outcomes] of Object.entries(all)) {
      for (const o of outcomes) expect(script(block(`${key}: ${o}`))).toEqual({ [key]: [o] });
      expect(script(block(`${key}: [${outcomes.join(',')}]`))).toEqual({ [key]: outcomes });
    }
    expect(script(block('review: ok', 'qa: [ok, changes]'))).toEqual({
      review: ['approve'],
      qa: ['approve', 'changes'],
    });
  });

  it('ignores comments, blank lines, and spaces (R3)', () => {
    const s = script(block('# a comment', '', '  code :  [ fail ,ok ]   # end', '   ', 'check: fail'));
    expect(s).toEqual({ code: ['fail', 'ok'], check: ['fail'] });
  });

  it('gives an error with the line number and the line (R5)', () => {
    const cases: [string[], string][] = [
      [['code: ok', 'review: maybe'], 'sim block, line 2: unknown outcome "maybe" for "review" (approve, ok, changes)'],
      [['colour: ok'], 'sim block, line 1: unknown key "colour"'],
      [['', 'code: []'], 'sim block, line 2: empty value for "code"'],
      [['code:'], 'sim block, line 1: empty value'],
      [['code: ok', '# c', 'code: fail'], 'sim block, line 3: duplicate key "code"'],
      [['code ok'], 'sim block, line 1: no ":"'],
    ];
    for (const [lines, error] of cases) {
      const r = parseSimScript(block(...lines));
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.error).toContain(error);
      const bad = lines.filter((l) => l.trim() && !l.startsWith('#')).pop() as string;
      expect(r.error).toContain(bad.trim());
    }
    const two = parseSimScript(`${block('code: ok')}\n${block('qa: ok')}`);
    expect(two.ok).toBe(false);
  });

  it('reads each short form (R6)', () => {
    const forms: Record<string, SimScript> = {
      'sim:fail': { code: ['fail', 'ok'] },
      'sim:specfail': { spec: ['fail', 'ok'] },
      'sim:blocked': { code: ['blocked'] },
      'sim:review': { review: ['changes', 'approve'] },
      'sim:loop': { review: ['changes'] },
      'sim:qa': { qa: ['changes', 'ok'] as never },
      'sim:questions': { spec: ['questions', 'ok'] },
      'sim:mermaid': { spec: ['mermaid', 'ok'] },
      'sim:check': { check: ['fail', 'ok'] },
      'sim:epic': { plan: ['epic'] },
      'sim:bigplan': { plan: ['bigplan'] },
      'sim:planquestions': { plan: ['questions', 'epic'] },
      'sim:prreview': { pr: ['prreview'] },
      'sim:prspec': { pr: ['prspec'] },
      'sim:prreply': { pr: ['prreply'] },
      'sim:conflict': { merge: ['dirty'] },
    };
    for (const [marker, want] of Object.entries(forms)) {
      const got = script(`text ${marker}.`);
      expect(got).toEqual(want);
    }
  });

  it('joins two markers for one key, and lets a block key win (R6)', () => {
    expect(script('sim:specfail sim:questions')).toEqual({ spec: ['fail', 'questions', 'ok'] });
    expect(script('sim:blocked sim:fail')).toEqual({ code: ['blocked', 'fail', 'ok'] });
    expect(script('sim:review sim:loop')).toEqual({ review: ['changes'] });
    expect(script(`sim:fail sim:check\n${block('code: blocked')}`)).toEqual({
      code: ['blocked'],
      check: ['fail', 'ok'],
    });
  });

  it('does not read a marker inside the block', () => {
    expect(script(block('code: ok # sim:fail'))).toEqual({ code: ['ok'] });
  });

  it('formats a script back to the same script (R10)', () => {
    const s: SimScript = {
      plan: ['epic'],
      spec: ['questions', 'ok'],
      code: ['fail', 'ok'],
      review: ['changes', 'approve'],
      qa: ['changes'],
      check: ['fail', 'ok'],
      pr: ['prspec'],
    };
    expect(script(formatSimScript(s))).toEqual(s);
    expect(formatSimScript({})).toBe('');
  });
});

describe('the simulated parts with a script', () => {
  async function run(role: 'plan' | 'spec' | 'code', body: string, attempt = 1) {
    const runner = new SimulatedRunner('sim', 'local', 1);
    const ws = await runner.start({ taskId: 1, runId: 'r', image: 'x', env: {} }, () => undefined);
    const p = defaultPipeline('simulated');
    return new SimulatedAgent(0.01).run(
      {
        taskId: 1,
        runId: 'r',
        step: p[role],
        round: 0,
        attempt,
        previousOutcomes: [],
        issue: { repo: 'a/b', number: 1, title: 'T', body, url: 'u', comments: [], readAt: '' },
        checkpoint: null,
        findings: [],
        spec: null,
        comments: [],
        problem: null,
        specBase: null,
        instruction: null,
        check: null,
        prepare: null,
      },
      { runner, workspace: ws, emit: () => undefined, signal: new AbortController().signal },
    );
  }

  it('fails the step with the parser error (R8)', async () => {
    const r = await run('code', block('code: ok', 'review: maybe'));
    expect(r.outcome).toBe('failed');
    expect(r.error).toContain('sim block, line 2: unknown outcome "maybe"');
    expect(r.outputs).toEqual({});
  });

  it('uses the attempt as the index of the code step', async () => {
    const body = block('code: [fail, fail, ok]');
    expect((await run('code', body, 1)).outcome).toBe('failed');
    expect((await run('code', body, 2)).outcome).toBe('failed');
    expect((await run('code', body, 3)).outcome).toBe('succeeded');
  });

  it('writes a sim block, with no plan line and no marker, into each story (R10)', async () => {
    const r = await run('plan', 'sim:epic sim:review');
    const stories = r.plan?.stories ?? [];
    expect(stories).toHaveLength(3);
    for (const s of stories) {
      expect(s.body).not.toContain('sim:');
      expect(s.body).toContain('```sim\nreview: [changes, approve]\n```');
      expect(s.body).not.toContain('plan:');
      expect(script(s.body)).toEqual({ review: ['changes', 'approve'] });
    }
  });

  it('uses the defaults in the check and the PR review for a bad script (R9)', () => {
    const bad = block('check: maybe', 'pr: prreview');
    expect(simulatedCheck(bad, 0).exitCode).toBe(0);
    expect(simulatedReviewIds(bad, null)).toEqual([]);
    expect(simulatedCheck(block('check: [ok, fail]'), 1).exitCode).toBe(1);
    expect(simulatedReviewIds(block('pr: prspec'), null)).toHaveLength(1);
  });
});

describe('the source files (R11)', () => {
  it('have no regular expression with "sim:" outside sim-script.ts', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (e.name.endsWith('.ts')) files.push(join(d, e.name));
      }
    };
    walk(join(__dirname, '../src'));
    const bad = files.filter(
      (f) =>
        !f.endsWith('agent/sim-script.ts') && /\/[^/\n*][^/\n]*sim:[^/\n]*\/[a-z]*[.,;)]/.test(readFileSync(f, 'utf8')),
    );
    expect(bad).toEqual([]);
  });

  it('sim:conflict gives a dirty merge state; no marker and a bad script give clean', () => {
    expect(simulatedMergeState('Do it. sim:conflict')).toBe('dirty');
    expect(simulatedMergeState(block('merge: dirty'))).toBe('dirty');
    expect(simulatedMergeState('Do it.')).toBe('clean');
    expect(simulatedMergeState(`sim:conflict ${block('merge: maybe')}`)).toBe('clean');
  });
});
