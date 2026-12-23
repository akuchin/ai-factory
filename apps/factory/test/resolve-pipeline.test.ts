import { LEGACY_PIPELINE, type Pipeline, resolvePipeline, resolveStep } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { defaultPipeline } from './helpers/defaults';

const full = () => defaultPipeline('simulated') as Pipeline;

describe('resolvePipeline', () => {
  it('sets the triage step of an old pipeline', () => {
    const p = { ...full(), triage: undefined };
    expect(resolvePipeline(p).triage).toEqual(LEGACY_PIPELINE.triage(p.code.agent));
  });

  it('sets the plan step of an old pipeline', () => {
    const p = { ...full(), plan: undefined };
    expect(resolvePipeline(p).plan).toEqual(LEGACY_PIPELINE.plan(p.spec.agent));
  });

  it('sets the epic settings, with no automatic split', () => {
    const p = { ...full(), epic: undefined };
    expect(resolvePipeline(p).epic).toEqual({
      ...LEGACY_PIPELINE.epic,
      autoSplit: false,
      commitStorySpecs: true,
      planApproval: 'manual',
    });
    expect(resolvePipeline(p).epic.commitStorySpecs).toBe(true);
  });

  it('keeps the values of the first epic version', () => {
    const epic = { maxParallelStories: 5, storySpecApproval: 'manual' as const, maxConflictRounds: 7 };
    const r = resolvePipeline({ ...full(), epic });
    expect(r.epic).toEqual({
      ...epic,
      storyPr: LEGACY_PIPELINE.epic.storyPr,
      autoSplit: false,
      commitStorySpecs: true,
      planApproval: 'manual',
    });
  });

  it('sets withSelection to all when it is absent', () => {
    const p = full();
    expect(resolvePipeline({ ...p, withSelection: undefined }).withSelection).toBe('all');
    expect(resolvePipeline({ ...p, withSelection: 'spec' }).withSelection).toBe('spec');
  });

  it('sets commitSpec to true when it is absent and keeps false', () => {
    const p = full();
    expect(resolvePipeline({ ...p, commitSpec: undefined }).commitSpec).toBe(true);
    expect(resolvePipeline({ ...p, commitSpec: false }).commitSpec).toBe(false);
  });

  it('keeps the saved values of the epic settings', () => {
    const p = full();
    const epic = { ...p.epic!, planApproval: 'auto' as const, commitStorySpecs: false };
    expect(resolvePipeline({ ...p, epic }).epic).toMatchObject({ planApproval: 'auto', commitStorySpecs: false });
  });

  it('gives the full history when it is absent and keeps "shallow"', () => {
    const p = full();
    expect(resolvePipeline({ ...p, history: undefined }).history).toBe('full');
    expect(resolvePipeline({ ...p, history: 'shallow' }).history).toBe('shallow');
  });

  it('sets no baseline check when it is absent', () => {
    expect(resolvePipeline({ ...full(), baselineCheck: undefined }).baselineCheck).toBe(false);
  });

  it('sets the CI checks to off when they are absent', () => {
    const p = { ...full(), prChecks: undefined, maxCiRounds: undefined, prChecksIgnore: undefined };
    expect(resolvePipeline(p)).toMatchObject({ prChecks: 'off', maxCiRounds: 0, prChecksIgnore: [] });
  });

  it('sets the missing limits', () => {
    const r = resolvePipeline({
      ...full(),
      questionTimeoutMinutes: undefined,
      maxPrRounds: undefined,
      prClosedDays: undefined,
      maxConflictRounds: undefined,
    });
    expect([r.questionTimeoutMinutes, r.maxPrRounds, r.prClosedDays, r.maxConflictRounds]).toEqual([
      LEGACY_PIPELINE.questionTimeoutMinutes,
      LEGACY_PIPELINE.maxPrRounds,
      LEGACY_PIPELINE.prClosedDays,
      LEGACY_PIPELINE.epic.maxConflictRounds,
    ]);
  });

  it('R2: keeps prConflict as it is, also with no value', () => {
    expect(resolvePipeline({ ...full(), prConflict: 'auto' }).prConflict).toBe('auto');
    expect(resolvePipeline({ ...full(), prConflict: undefined }).prConflict).toBeUndefined();
  });

  it('sets the model of each step', () => {
    const f = full();
    const bare = <T extends object>(s: T): T => ({ ...s, model: undefined });
    const r = resolvePipeline({
      ...f,
      spec: bare(f.spec),
      code: bare(f.code),
      checks: f.checks.map(bare),
      triage: bare(f.triage!),
      plan: bare(f.plan!),
    });
    const steps = [r.spec, r.code, ...r.checks, r.triage, r.plan];
    expect(steps.map((s) => s.model)).toEqual(steps.map(() => LEGACY_PIPELINE.model));
  });

  it('gives an equal pipeline for a full pipeline and does not change the input', () => {
    const p = full();
    const copy = structuredClone(p);
    expect(resolvePipeline(p)).toEqual(p);
    expect(p).toEqual(copy);
  });
});

describe('resolveStep', () => {
  it('keeps a model and sets a missing one', () => {
    const s = full().code;
    expect(resolveStep({ ...s, model: 'x-strong' }).model).toBe('x-strong');
    expect(resolveStep({ ...s, model: undefined }).model).toBe(LEGACY_PIPELINE.model);
  });
});
