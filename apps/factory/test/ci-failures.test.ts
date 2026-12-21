import { describe, expect, it } from 'vitest';
import {
  buildCiFailureContext,
  type CiCheckRun,
  type CiLimits,
  type CiPrData,
  type CiStatus,
} from '../src/domain/ci-failures';

const limits: CiLimits = {
  summaryChars: 3000,
  annotations: 20,
  annotationChars: 500,
  logLines: 60,
  logChars: 6000,
  totalChars: 20000,
};
interface Ignore {
  names: string[];
  appId: number | null;
}
const noIgnore: Ignore = { names: [], appId: null };

const run = (o: Partial<CiCheckRun> = {}): CiCheckRun => ({
  name: 'build',
  status: 'completed',
  conclusion: 'failure',
  detailsUrl: 'https://ci/1',
  outputTitle: 'Build failed',
  outputSummary: 'One error',
  app: { id: 5, slug: 'other' },
  annotations: [],
  jobSteps: null,
  log: null,
  ...o,
});
const status = (o: Partial<CiStatus> = {}): CiStatus => ({
  context: 'ci/ext',
  state: 'failure',
  description: 'It broke',
  targetUrl: 'https://ext/1',
  ...o,
});
const pr = (checkRuns: CiCheckRun[], statuses: CiStatus[] = []): CiPrData[] => [
  { repo: 'o/r', number: 7, checkRuns, statuses },
];
const build = (data: CiPrData[], l: Partial<CiLimits> = {}, ignore: Ignore = noIgnore) =>
  buildCiFailureContext(data, { ...limits, ...l }, ignore);

describe('buildCiFailureContext', () => {
  it('gives the name, the summary, and the annotations of a failed check run', () => {
    const text = build(
      pr([
        run({
          annotations: [
            { path: 'a.ts', startLine: 3, level: 'warning', title: null, message: 'warn' },
            { path: 'b.ts', startLine: 9, level: 'failure', title: null, message: 'boom' },
          ],
        }),
      ]),
    );
    expect(text).toContain('"build" of o/r#7: failure');
    expect(text).toContain('One error');
    expect(text).toContain('https://ci/1');
    expect(text?.indexOf('b.ts:9 [failure] boom')).toBeGreaterThan(-1);
    expect(text?.indexOf('b.ts:9')).toBeLessThan(text?.indexOf('a.ts:3') ?? 0);
  });

  it('gives the last lines of the failed step of a GitHub Actions run, with no timestamps and no ANSI codes', () => {
    const log = [
      '2026-01-01T10:00:00.0000000Z before step',
      '2026-01-01T10:00:05.0000000Z \u001b[31merror: bad\u001b[0m',
      '2026-01-01T10:00:06.0000000Z second line',
      '2026-01-01T10:01:00.0000000Z after step',
    ].join('\n');
    const text = build(
      pr([
        run({
          app: { id: 15368, slug: 'github-actions' },
          log,
          jobSteps: [
            {
              name: 'Set up',
              conclusion: 'success',
              startedAt: '2026-01-01T10:00:00Z',
              completedAt: '2026-01-01T10:00:01Z',
            },
            {
              name: 'Test',
              conclusion: 'failure',
              startedAt: '2026-01-01T10:00:04Z',
              completedAt: '2026-01-01T10:00:07Z',
            },
          ],
        }),
      ]),
    );
    expect(text).toContain('failed step "Test"');
    expect(text).toContain('error: bad\nsecond line');
    expect(text).not.toContain('before step');
    expect(text).not.toContain('after step');
    expect(text).not.toMatch(/\d{4}-\d\d-\d\dT/);
    expect(text).not.toContain('\u001b');
  });

  it('gives only the context, the state, the description, and the URL of a failed status', () => {
    const text = build(pr([], [status()]));
    expect(text).toContain('Status "ci/ext" of o/r#7: failure');
    expect(text).toContain('It broke');
    expect(text).toContain('https://ext/1');
  });

  it('gives null when no counted item failed', () => {
    const ok = ['success', 'skipped', 'neutral', null].map((conclusion) =>
      run({ conclusion, status: conclusion === null ? 'in_progress' : 'completed' }),
    );
    expect(build(pr(ok, [status({ state: 'success' }), status({ state: 'pending' })]))).toBeNull();
  });

  it('counts timed_out and startup_failure as failed, and error as a failed status', () => {
    const text = build(
      pr(
        [run({ name: 'a', conclusion: 'timed_out' }), run({ name: 'b', conclusion: 'startup_failure' })],
        [status({ context: 'c', state: 'error' })],
      ),
    );
    expect(text).toContain('"a"');
    expect(text).toContain('"b"');
    expect(text).toContain('"c"');
  });

  it('leaves out a name in the ignore list and a check run of the factory App', () => {
    const data = pr(
      [run({ name: 'flaky' }), run({ name: 'factory-check', app: { id: 99, slug: 'factory' } }), run({ name: 'real' })],
      [status({ context: 'flaky' })],
    );
    const text = build(data, {}, { names: ['flaky'], appId: 99 });
    expect(text).toContain('"real"');
    expect(text).not.toContain('flaky');
    expect(text).not.toContain('factory-check');
    expect(build(pr([run({ name: 'flaky' })]), {}, { names: ['flaky'], appId: null })).toBeNull();
  });

  describe('limits', () => {
    it('cuts the summary', () => {
      const text = build(pr([run({ outputSummary: 'x'.repeat(50) })]), { summaryChars: 10 });
      expect(text).toContain('[cut by the factory: 40 more characters]');
    });

    it('cuts the annotations and each annotation text', () => {
      const annotations = Array.from({ length: 5 }, (_, i) => ({
        path: 'a.ts',
        startLine: i,
        level: 'failure',
        title: null,
        message: 'm'.repeat(30),
      }));
      const text = build(pr([run({ annotations })]), { annotations: 2, annotationChars: 10 });
      expect(text).toContain('[cut by the factory: 3 more annotations]');
      expect(text).toContain('[cut by the factory: 20 more characters]');
      expect(text).not.toContain('a.ts:2');
    });

    it('cuts the log lines and the log characters', () => {
      const log = Array.from({ length: 10 }, (_, i) => `line${i}`).join('\n');
      const actions = { app: { id: 1, slug: 'github-actions' }, log };
      const byLines = build(pr([run(actions)]), { logLines: 3 });
      expect(byLines).toContain('[cut by the factory: 7 more lines]');
      expect(byLines).toContain('line9');
      expect(byLines).not.toContain('line6');
      const byChars = build(pr([run(actions)]), { logChars: 12 });
      expect(byChars).toMatch(/\[cut by the factory: \d+ more characters\]/);
    });

    it('cuts the full text', () => {
      const many = Array.from({ length: 30 }, (_, i) => run({ name: `check${i}`, outputSummary: 'y'.repeat(500) }));
      const text = build(pr(many), { totalChars: 1000 }) ?? '';
      expect(text).toMatch(/\[cut by the factory: \d+ more characters\]$/);
      expect(text.length).toBeLessThanOrEqual(1000 + '\n[cut by the factory: 99999 more characters]'.length);
    });
  });
});
