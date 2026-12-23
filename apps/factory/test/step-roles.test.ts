import { describe, expect, it } from 'vitest';
import type { StepInput } from '../src/temporal/step-types';
import {
  baseInput,
  codeInput,
  isCodeInput,
  isPlanInput,
  isSpecInput,
  planInput,
  readCode,
  readPlan,
  readSpec,
  readTriage,
  specInput,
} from '../src/temporal/step-roles';
import { defaultPipeline } from './helpers/defaults';

const p = defaultPipeline('simulated');
const c = (step: typeof p.spec, prRound = 0) => ({ taskId: 7, step, round: 1, prRound });
const head = (step: typeof p.spec, prRound = 0) => ({
  taskId: 7,
  step,
  round: 1,
  findings: [],
  ...(prRound ? { prRound } : {}),
});
const check = { script: 'x', source: 'command', maxSeconds: 5 } as const;

describe('input builders', () => {
  it.each([0, 2])('spec, prRound %i', (n) => {
    expect(specInput(c(p.spec, n), 'revise')).toStrictEqual({ ...head(p.spec, n), specMode: 'revise' });
  });

  it('plan: instruction only when it is not empty', () => {
    expect(planInput(c(p.plan), 'split', '')).toStrictEqual({ ...head(p.plan), specMode: 'split' });
    expect(planInput(c(p.plan, 2), 'replan', 'why')).toStrictEqual({
      ...head(p.plan, 2),
      specMode: 'replan',
      instruction: 'why',
    });
  });

  it('code: null instruction and check, prReview and mergeBase only when true', () => {
    const none = { findings: [], instruction: null, check: null, prReview: false, mergeBase: false };
    expect(codeInput(c(p.code), none)).toStrictEqual({ ...head(p.code), instruction: null, check: null });
    const f = { source: 'check', severity: 'blocking', title: 't', detail: 'd' } as const;
    const full = { findings: [f], instruction: 'go', check, prReview: true, mergeBase: true };
    expect(codeInput(c(p.code, 2), full)).toStrictEqual({ ...head(p.code, 2), ...full });
  });

  it.each([['triage'], ['review'], ['qa']] as const)('%s: the common part only', (role) => {
    const step = role === 'triage' ? p.triage : p.checks.find((s) => s.role === role)!;
    expect(baseInput(c(step, 1))).toStrictEqual(head(step, 1));
  });
});

describe('result readers', () => {
  const common = { step: 's', outcome: 'failed' as const, summary: 'x', findings: [] };

  it('give the old fallback values for a result with no role fields', () => {
    expect(readSpec(common)).toMatchObject({ specVersion: 0, mermaidErrors: 0, openQuestions: null });
    expect(readPlan(common).planStories).toBe(1);
    expect(readCode(common).checkFailed).toBe(false);
    expect(readTriage(common).prRoute).toBe('code');
  });

  it('give the stored values back', () => {
    const spec = { ...common, specVersion: 3, mermaidErrors: 2, openQuestions: 4 };
    expect(readSpec(spec)).toMatchObject({ specVersion: 3, mermaidErrors: 2, openQuestions: 4 });
    expect(readPlan({ ...spec, planStories: 5 }).planStories).toBe(5);
    expect(readCode({ ...common, checkFailed: true }).checkFailed).toBe(true);
    expect(readTriage({ ...common, prRoute: 'spec' }).prRoute).toBe('spec');
  });
});

describe('role checks', () => {
  it('narrow by the role of the step', () => {
    const at = (step: typeof p.spec): StepInput => baseInput(c(step));
    expect([p.spec, p.plan, p.code, p.triage].map((s) => isSpecInput(at(s)))).toEqual([true, true, false, false]);
    expect([p.spec, p.plan, p.code].map((s) => isPlanInput(at(s)))).toEqual([false, true, false]);
    expect([p.spec, p.code].map((s) => isCodeInput(at(s)))).toEqual([false, true]);
  });
});
