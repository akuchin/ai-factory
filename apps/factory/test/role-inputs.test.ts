import type { StepRole } from '@ai-factory/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentInput } from '../src/agent/types';
import { activityEnv, ScriptedAgent } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';
import type { AnyStepInput } from './helpers/step-types';

const INPUTS = [
  'spec',
  'problem',
  'specBase',
  'check',
  'prepare',
  'prReview',
  'prTests',
  'ciFailures',
  'epic',
] as const;

type Case = [string, StepRole, Partial<AnyStepInput>, (typeof INPUTS)[number][]];

const CASES: Case[] = [
  ['with no mode', 'spec', {}, ['prepare', 'epic']],
  ['in the mode new', 'spec', { specMode: 'new' }, ['prepare', 'epic']],
  ['in the mode revise', 'spec', { specMode: 'revise' }, ['spec', 'specBase', 'prepare', 'epic']],
  ['in the mode problem', 'spec', { specMode: 'problem' }, ['spec', 'problem', 'specBase', 'prepare', 'epic']],
  ['in the mode pr_feedback', 'spec', { specMode: 'pr_feedback' }, ['spec', 'specBase', 'prepare', 'prReview', 'epic']],
  ['in the mode new', 'plan', { specMode: 'new' }, ['epic']],
  ['in the mode problem', 'plan', { specMode: 'problem' }, ['spec', 'specBase', 'epic']],
  ['for a PR review', 'code', { prReview: true }, ['spec', 'check', 'prepare', 'prReview', 'ciFailures', 'epic']],
  ['for no PR review', 'code', {}, ['spec', 'check', 'prepare', 'epic']],
  ['with no PR round', 'code', { prReview: true, prRound: 0 }, ['spec', 'check', 'prepare', 'epic']],
  ['in a PR round', 'review', {}, ['spec', 'prepare', 'epic']],
  ['in a PR round', 'qa', {}, ['spec', 'prepare', 'prTests', 'epic']],
  ['with no PR round', 'qa', { prRound: 0 }, ['spec', 'prepare', 'epic']],
  ['in a PR round', 'triage', {}, ['spec', 'prReview', 'ciFailures']],
  ['with no PR round', 'triage', { prRound: 0 }, ['spec']],
];

describe('the inputs of a role', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => cleanup?.());

  it.each(CASES)('%s: the %s run gets its inputs', async (_name, role, rest, expected) => {
    let seen: AgentInput | undefined;
    const scripted = Object.assign(
      new ScriptedAgent((input) => {
        seen = input;
        return { outcome: 'failed', error: 'only the input matters' };
      }),
      { usesWorkspaceInputs: true, usesRepository: true },
    );
    const defaults = defaultPipeline('scripted');
    const pipeline = {
      ...defaults,
      check: { script: 'npm test', source: 'command', maxSeconds: 60 },
      prepare: { script: 'npm ci', source: 'command', maxSeconds: 60 },
    };
    const e = await activityEnv({ agents: { scripted }, pipeline });
    cleanup = e.cleanup;
    e.task.kind = 'epic';
    Object.assign(e.store.spec, {
      listSpecVersions: async () => [{ version: 1, content: '# Spec', baseSha: '0'.repeat(40) }],
      latestProblem: async () => ({ content: 'the problem' }),
    });
    Object.assign(e.store.prs, {
      prReviewInput: async () => ({
        reviews: [{ id: 1, author: 'a', body: 'add a test', kind: 'test', reason: 'r' }],
        comments: [],
      }),
      prRoundCiFailures: async () => 'the CI failures',
    });
    Object.assign(e.store.stories, {
      listStories: async () => [
        { id: 2, storyKey: 'one', title: 'One', state: 'coding', story: { dependsOn: [], areas: [] } },
      ],
    });
    await e.env.run(e.activities.runAgentStep, {
      taskId: 1,
      step: { ...defaults.code, role, name: role },
      round: 0,
      prRound: 1,
      check: { script: 'npm test', source: 'command', maxSeconds: 60 },
      findings: [],
      ...rest,
    });

    const got = INPUTS.filter((key) => {
      const value = seen?.[key];
      return Array.isArray(value) ? value.length > 0 : !!value;
    });
    expect(got).toEqual(expected);
  });
});
