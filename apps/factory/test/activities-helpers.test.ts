import { describe, expect, it } from 'vitest';
import type { EventBody, EventSource } from '@ai-factory/shared';
import type { AgentResult } from '../src/agent/types';
import { SecretError } from '../src/secrets';
import { decideAbort, describeInput, inputParts, parseCheckFindings } from '../src/temporal/activities';

const none = { checkpoint: null, spec: null, comments: [], problem: null, specBase: null, check: null, prepare: null };

describe('describeInput', () => {
  it('joins the parts', () => {
    expect(describeInput(['issue text', 'no checkpoint', 'spec v2', '3 comments'])).toBe(
      'Input: issue text, no checkpoint, spec v2, 3 comments.',
    );
  });

  it('has the text of a run with no checkpoint and no spec', () => {
    const text = describeInput(inputParts(none, { findings: [] }));
    expect(text).toContain('no checkpoint');
    expect(text).toContain('no spec');
  });

  it('has the text of a run with all parts', () => {
    const parts = inputParts(
      {
        checkpoint: { version: 3 },
        spec: { version: 2 },
        comments: [1, 2],
        problem: 'text',
        specBase: { old: 'abcdef123456' },
        check: { source: 'ai-factory.yaml', sha: '84c9c58' },
        prepare: { source: 'default' },
      },
      { findings: [1, 2, 3], instruction: 'do this' },
    );
    const text = describeInput(parts);
    for (const part of ['checkpoint v3', 'spec v2', '3 findings', '2 comments', 'instruction', 'problem']) {
      expect(text).toContain(part);
    }
    expect(text).toContain('ai-factory.yaml@84c9c58');
    expect(text).toContain('abcdef1');
    expect(text).not.toContain('abcdef123456');
  });
});

describe('decideAbort', () => {
  const step = { maxSeconds: 600, maxCostUsd: 2.5 };
  const result = { outcome: 'succeeded', summary: 'Done.' } as AgentResult;
  const decide = (reason: Parameters<typeof decideAbort>[0], thrown: unknown = null, r: AgentResult | null = result) =>
    decideAbort(reason, thrown, r, step);

  it('maps each reason', () => {
    expect(decide('stop')).toEqual({ kind: 'cancel' });
    expect(decide('shutdown')).toEqual({ kind: 'shutdown' });
    expect(decide('time_limit')).toEqual({ kind: 'limit', error: 'The step went above the time limit of 600 s.' });
    expect(decide('cost_limit')).toEqual({ kind: 'limit', error: 'The step went above the cost limit of $2.5.' });
  });

  it('lets a reason win over a thrown error', () => {
    expect(decide('stop', new Error('x'))).toEqual({ kind: 'cancel' });
    expect(decide('time_limit', new SecretError('x'))).toMatchObject({ kind: 'limit' });
  });

  it('gives a secret error as a result', () => {
    expect(decide(null, new SecretError('bad secret'), null)).toEqual({ kind: 'secret', error: 'bad secret' });
  });

  it('gives an infrastructure error for another error or no result', () => {
    expect(decide(null, new Error('boom'))).toEqual({ kind: 'infra', error: 'Infrastructure error: boom' });
    expect(decide(null, null, null)).toMatchObject({ kind: 'infra' });
  });

  it('continues with a normal result', () => {
    expect(decide(null)).toEqual({ kind: 'continue', result });
  });
});

describe('parseCheckFindings', () => {
  const parse = (text: string) => {
    const events: { source: EventSource; body: EventBody }[] = [];
    const findings = parseCheckFindings(new TextEncoder().encode(text), (source, body) =>
      events.push({ source, body }),
    );
    return { findings, events };
  };

  it('reads a correct list', () => {
    const { findings, events } = parse(
      JSON.stringify([{ title: 'T', severity: 'major', detail: 'D', file: 'a.ts', line: 4 }]),
    );
    expect(findings).toEqual([{ source: 'check', severity: 'major', title: 'T', detail: 'D', file: 'a.ts', line: 4 }]);
    expect(events).toEqual([]);
  });

  it('makes an unknown severity blocking', () => {
    expect(parse('[{"title":"T","severity":"huge"},{"title":"U"}]').findings.map((f) => f.severity)).toEqual([
      'blocking',
      'blocking',
    ]);
  });

  it('skips entries with no title', () => {
    expect(parse('[{"detail":"x"},{"title":5},{"title":"T"}]').findings.map((f) => f.title)).toEqual(['T']);
  });

  it('gives no findings when the value is not an array', () => {
    expect(parse('{"title":"T"}').findings).toEqual([]);
  });

  it('gives a warning for JSON that is not correct', () => {
    const { findings, events } = parse('{nope');
    expect(findings).toEqual([]);
    expect(events).toEqual([
      {
        source: 'factory',
        body: { type: 'log', level: 'warn', text: 'out/check.json is not correct JSON. The factory ignores it.' },
      },
    ]);
  });
});
