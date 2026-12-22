import { describe, expect, it } from 'vitest';
import type { EnvironmentCheckReport } from '@ai-factory/shared';
import { environmentCheckOf } from '../src/db/environment-checks';

const report = (o: Partial<EnvironmentCheckReport>): EnvironmentCheckReport => ({
  repo: 'a/b',
  branch: 'default',
  sha: 'abcdef1234567890',
  state: 'passed',
  startedAt: 'T0',
  finishedAt: 'T1',
  runner: null,
  image: null,
  secrets: false,
  steps: [],
  notFound: [],
  error: null,
  ...o,
});

describe('environmentCheckOf', () => {
  it('R12: no report is unknown', () => {
    expect(environmentCheckOf(null)).toEqual({
      id: 'environment',
      title: 'The environment works',
      status: 'unknown',
      detail: 'Not checked. An admin can use Check environment.',
    });
  });

  it('R12: running is unknown with the start time', () => {
    expect(environmentCheckOf(report({ state: 'running', finishedAt: null }))).toMatchObject({
      status: 'unknown',
      detail: 'Running since T0.',
    });
  });

  it('R12: passed is ok with the branch, the short SHA, and the time', () => {
    expect(environmentCheckOf(report({}))).toMatchObject({
      status: 'ok',
      detail: expect.stringMatching(/^Passed on the default branch at abcdef1, T1\.$/),
    });
  });

  it('R12: failed and error are fail with the first failed step or the error', () => {
    const failed = report({
      state: 'failed',
      steps: [{ id: 'prepare', status: 'fail', exitCode: 2, seconds: 1, detail: '', tail: [], findings: [] }],
    });
    expect(environmentCheckOf(failed)).toMatchObject({
      status: 'fail',
      detail: expect.stringContaining('prepare script'),
    });
    expect(environmentCheckOf(report({ state: 'error', error: 'boom' }))).toMatchObject({
      status: 'fail',
      detail: expect.stringContaining('boom'),
    });
  });
});
