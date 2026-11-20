import { describe, expect, it } from 'vitest';
import { ClaudeStreamParser } from '../src/agent/claude-stream';
import { packTar, unpackTar } from '../src/runner/tar';
import { prBody } from '../src/github/pr';

const enc = new TextEncoder();
const dec = new TextDecoder();

describe('tar', () => {
  it('packs and unpacks files', () => {
    const long = `${'a'.repeat(90)}/${'b'.repeat(60)}.txt`;
    const files = {
      'in/issue.md': enc.encode('# Issue\n'),
      'in/empty': new Uint8Array(),
      [long]: enc.encode('x'.repeat(1000)),
    };
    const out = unpackTar(packTar(files));
    expect(Object.keys(out).sort()).toEqual(Object.keys(files).sort());
    expect(dec.decode(out['in/issue.md'])).toBe('# Issue\n');
    expect(out[long]!.length).toBe(1000);
  });

  it('refuses a path with ".."', () => {
    expect(() => packTar({ '../x': new Uint8Array() })).toThrow(/\.\./);
  });
});

describe('ClaudeStreamParser', () => {
  const lines = [
    { type: 'system', subtype: 'init', model: 'claude-sonnet-5-5', session_id: 's1' },
    {
      type: 'assistant',
      message: {
        id: 'm1',
        content: [{ type: 'text', text: 'I read the issue.' }],
        usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 20 },
      },
    },
    {
      type: 'assistant',
      message: {
        id: 'm1',
        content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cargo test' } }],
        usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 25 },
      },
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'ok' }] }] },
    },
    {
      type: 'assistant',
      message: { id: 'm2', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 3, output_tokens: 7 } },
    },
    { type: 'result', subtype: 'success', is_error: false, result: 'All done.', total_cost_usd: 0.42, num_turns: 3 },
  ].map((l) => JSON.stringify(l));

  it('converts the stream to run events', () => {
    const p = new ClaudeStreamParser();
    const events = lines.flatMap((l) => p.push(l));
    expect(events.map((e) => e.type)).toEqual([
      'message',
      'message',
      'usage',
      'tool.call',
      'usage',
      'tool.result',
      'message',
      'usage',
      'usage',
    ]);
    expect(events.find((e) => e.type === 'tool.call')).toMatchObject({ name: 'Bash', input: 'cargo test' });
    expect(events.find((e) => e.type === 'tool.result')).toMatchObject({ name: 'Bash', ok: true, output: 'ok' });
    expect(p.model).toBe('claude-sonnet-5-5');
    expect(p.result).toMatchObject({ isError: false, costUsd: 0.42, text: 'All done.' });
    // The blocks of one message share the usage: count the message one time, with its last values.
    expect(p.usage()).toEqual({ inputTokens: 18, outputTokens: 32, cacheReadTokens: 100, costUsd: 0.42 });
    // Before the result line, the cost is an estimate from the Sonnet 5.5 prices.
    const live = events.filter((e) => e.type === 'usage');
    // m1: 10 in, 5 cache write, 100 cache read, 25 out. Cost: (10*2 + 5*2.5 + 100*0.1 + 25*10) / 1e6.
    expect(live[1]).toMatchObject({ usage: { costUsd: 0.0003 } });
    expect(live.at(-1)).toMatchObject({ usage: { costUsd: 0.42 } });
  });

  it('keeps a line that is not JSON as a log line', () => {
    expect(new ClaudeStreamParser().push('npm warn something')).toEqual([
      { type: 'log', level: 'info', text: 'npm warn something' },
    ]);
  });
});

describe('prBody', () => {
  it('lists open findings only in a draft', () => {
    const findings = [
      { source: 'review', severity: 'blocking' as const, title: 'Bug', file: 'a.rs', line: 3 },
      { source: 'qa', severity: 'minor' as const, title: 'Note' },
    ];
    const base = {
      issueNumber: 14,
      taskUrl: 'http://localhost:8080/tasks/1',
      codeSummaries: [{ round: 0, summary: 'Done. Differences: none.' }],
      findings,
      spec: null,
      instructions: [],
      commits: [],
    };
    expect(prBody({ ...base, draft: true })).toContain('## Open findings');
    const ready = prBody({ ...base, draft: false });
    expect(ready).not.toContain('## Open findings');
    expect(ready).toContain('Closes #14.');
    expect(ready).toContain('**minor**, qa: Note');
    expect(ready).toContain('## Summary\n\nDone. Differences: none.');
    expect(ready).not.toContain('## Fix rounds');
  });

  it('keeps the first code summary and lists the fix rounds', () => {
    const body = prBody({
      issueNumber: 22,
      taskUrl: 'u',
      findings: [],
      spec: null,
      instructions: [],
      commits: [],
      draft: false,
      codeSummaries: [
        { round: 0, summary: 'Added X. Differences: Y.' },
        { round: 1, summary: 'Fixed a flaky test.' },
      ],
    });
    expect(body).toContain('## Summary\n\nAdded X. Differences: Y.');
    expect(body).toContain('## Fix rounds\n\n- Round 1: Fixed a flaky test.');
  });
});

describe('prBody of a story with no spec file', () => {
  const body = (path: string | null) =>
    prBody({
      issueNumber: 22,
      taskUrl: 'u',
      findings: [],
      spec: {
        version: 2,
        path,
        url: path ? 'https://github.com/o/r/blob/b/f.md' : null,
        historyUrl: 'u#spec',
        by: 'auto',
      },
      instructions: [],
      commits: [],
      draft: false,
      codeSummaries: [],
    });

  it('shows the version and the task page link, with no file', () => {
    expect(body(null)).toContain(
      'Approved spec: version 2 (approved automatically). Text, history and comments: u#spec',
    );
    expect(body('docs/specs/f.md')).toContain('[`docs/specs/f.md`](https://github.com/o/r/blob/b/f.md) (version 2');
  });
});
