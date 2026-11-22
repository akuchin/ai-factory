import { describe, expect, expectTypeOf, it } from 'vitest';
import type { BaseAgentInput, CodeAgentInput, SpecAgentInput } from '../src/agent/types';
import type { CodeStepInput, StepInput, StepResult } from '../src/temporal/deps';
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
const json = (x: unknown) => JSON.stringify(x);
const head = (step: typeof p.spec, prRound?: number) =>
  `"taskId":7,"step":${json(step)},"round":1${prRound ? `,"prRound":${prRound}` : ''}`;
const check = { script: 'x', source: 'command', maxSeconds: 5 } as const;

describe('input builders', () => {
  it.each([0, 2])('spec, prRound %i', (n) => {
    expect(json(specInput(c(p.spec, n), 'revise'))).toBe(`{${head(p.spec, n)},"findings":[],"specMode":"revise"}`);
  });

  it('plan: instruction only when it is not empty', () => {
    expect(json(planInput(c(p.plan), 'split', ''))).toBe(`{${head(p.plan)},"findings":[],"specMode":"split"}`);
    expect(json(planInput(c(p.plan, 2), 'replan', 'why'))).toBe(
      `{${head(p.plan, 2)},"findings":[],"specMode":"replan","instruction":"why"}`,
    );
  });

  it('code: null instruction and check, prReview and mergeBase only when true', () => {
    const none = { findings: [], instruction: null, check: null, prReview: false, mergeBase: false };
    expect(json(codeInput(c(p.code), none))).toBe(`{${head(p.code)},"findings":[],"instruction":null,"check":null}`);
    const f = { source: 'check', severity: 'blocking', title: 't', detail: 'd' } as const;
    const full = { findings: [f], instruction: 'go', check, prReview: true, mergeBase: true };
    expect(json(codeInput(c(p.code, 2), full))).toBe(
      `{${head(p.code, 2)},"findings":[${json(f)}],"instruction":"go","check":${json(check)},"prReview":true,"mergeBase":true}`,
    );
  });

  it.each([['triage'], ['review'], ['qa']] as const)('%s: the common part only', (role) => {
    const step = role === 'triage' ? p.triage : p.checks.find((s) => s.role === role)!;
    expect(json(baseInput(c(step, 1)))).toBe(`{${head(step, 1)},"findings":[]}`);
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

describe('types', () => {
  it('reject a read of a field of another role', () => {
    const r = {} as StepResult;
    const input = {} as StepInput;
    // @ts-expect-error specVersion is not in the common part
    r.specVersion;
    // @ts-expect-error check is not in the common part
    input.check;
    expectTypeOf<CodeStepInput['check']>().not.toBeNever();
  });

  it('reject a read of an agent input field of another role', () => {
    const input = {} as BaseAgentInput;
    // @ts-expect-error comments is not in the common part
    input.comments;
    // @ts-expect-error instruction is not in the common part
    input.instruction;
    expectTypeOf<SpecAgentInput['comments']>().not.toBeNever();
    expectTypeOf<CodeAgentInput['instruction']>().not.toBeNever();
  });
});
