import { getEventListeners } from 'node:events';
import type { Emit } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { execWithTimeout } from '../src/runner/exec-with-timeout';
import type { ExecOptions, Runner, Workspace } from '../src/runner/types';
import { AbortError } from '../src/util';

const ws = { id: 'w', runner: 'r', runId: 'x' } as Workspace;

type ExecFn = (opts: ExecOptions) => Promise<{ exitCode: number }>;
const fake = (fn: ExecFn) => ({ exec: (_w: Workspace, _c: string[], o: ExecOptions) => fn(o) }) as unknown as Runner;
const waitAbort = (o: ExecOptions) =>
  new Promise<void>((resolve) => o.signal.addEventListener('abort', () => resolve()));

function setup() {
  const logs: { level: string; text: string }[] = [];
  const emit = ((_k: string, e: { level: string; text: string }) =>
    logs.push({ level: e.level, text: e.text })) as unknown as Emit;
  return { logs, emit };
}
const base = (emit: Emit, signal = new AbortController().signal) => ({
  maxSeconds: 60,
  signal,
  emit,
  prefix: 'check',
  tailLines: 200,
});

describe('execWithTimeout', () => {
  it('rejects with AbortError and does not run the command when the signal is already aborted', async () => {
    let calls = 0;
    const run = fake(async () => {
      calls++;
      return { exitCode: 0 };
    });
    const ac = new AbortController();
    ac.abort();
    await expect(execWithTimeout(run, ws, ['x'], base(setup().emit, ac.signal))).rejects.toBeInstanceOf(AbortError);
    expect(calls).toBe(0);
  });

  it('returns the exit code', async () => {
    const { emit } = setup();
    for (const code of [0, 3]) {
      const r = await execWithTimeout(
        fake(async () => ({ exitCode: code })),
        ws,
        ['x'],
        base(emit),
      );
      expect(r).toMatchObject({ exitCode: code, timedOut: false });
    }
  });

  it('logs lines with the prefix and the level, and skips blank lines only on request', async () => {
    const run = fake(async (o) => {
      o.onStdout?.('a');
      o.onStdout?.('  ');
      o.onStderr?.('b');
      return { exitCode: 0 };
    });
    const a = setup();
    const keep = await execWithTimeout(run, ws, ['x'], base(a.emit));
    expect(a.logs).toEqual([
      { level: 'info', text: '[check] a' },
      { level: 'info', text: '[check]   ' },
      { level: 'warn', text: '[check] b' },
    ]);
    expect(keep.tail).toEqual(['a', '  ', 'b']);
    const b = setup();
    const skip = await execWithTimeout(run, ws, ['x'], { ...base(b.emit), skipBlankLines: true });
    expect(b.logs.map((l) => l.text)).toEqual(['[check] a', '[check] b']);
    expect(skip.tail).toEqual(['a', 'b']);
  });

  it('keeps only the last tailLines lines', async () => {
    const { emit } = setup();
    const run = fake(async (o) => {
      for (let i = 1; i <= 5; i++) o.onStdout?.(`l${i}`);
      return { exitCode: 0 };
    });
    const r = await execWithTimeout(run, ws, ['x'], { ...base(emit), tailLines: 2 });
    expect(r.tail).toEqual(['l4', 'l5']);
  });

  it('gives -1 at the time limit, when exec throws or resolves with a code', async () => {
    const { emit } = setup();
    const throwing = fake(async (o) => {
      await waitAbort(o);
      throw new Error('killed');
    });
    const resolving = fake(async (o) => {
      await waitAbort(o);
      return { exitCode: 137 };
    });
    for (const run of [throwing, resolving]) {
      const r = await execWithTimeout(run, ws, ['x'], { ...base(emit), maxSeconds: 0.02 });
      expect(r).toMatchObject({ exitCode: -1, timedOut: true });
    }
  });

  it('passes the reason of the parent to exec, and no shutdown at its own time limit', async () => {
    const reasons: unknown[] = [];
    const run = fake(async (o) => {
      await waitAbort(o);
      reasons.push(o.signal.reason);
      return { exitCode: 137 };
    });
    const parent = new AbortController();
    const p = execWithTimeout(run, ws, ['x'], base(setup().emit, parent.signal));
    parent.abort('shutdown');
    await expect(p).rejects.toBeInstanceOf(AbortError);
    await execWithTimeout(run, ws, ['x'], { ...base(setup().emit), maxSeconds: 0.02 });
    expect(reasons[0]).toBe('shutdown');
    expect(reasons[1]).not.toBe('shutdown');
  });

  it('throws when the parent signal aborts', async () => {
    const { emit } = setup();
    const cases: [Runner, unknown][] = [
      [
        fake(async (o) => {
          await waitAbort(o);
          throw new Error('killed');
        }),
        /killed/,
      ],
      [
        fake(async (o) => {
          await waitAbort(o);
          return { exitCode: 137 };
        }),
        AbortError,
      ],
    ];
    for (const [run, expected] of cases) {
      const parent = new AbortController();
      const p = execWithTimeout(run, ws, ['x'], base(emit, parent.signal));
      setTimeout(() => parent.abort(), 5);
      await expect(p).rejects.toThrow(expected as never);
    }
  });

  it('throws an exec error without a time limit', async () => {
    const { emit } = setup();
    await expect(
      execWithTimeout(
        fake(async () => {
          throw new Error('boom');
        }),
        ws,
        ['x'],
        base(emit),
      ),
    ).rejects.toThrow('boom');
  });

  it('leaves no listener on the parent signal, also after an exec error', async () => {
    const { emit } = setup();
    const { signal } = new AbortController();
    const failing = fake(async () => {
      throw new Error('x');
    });
    await execWithTimeout(
      fake(async () => ({ exitCode: 0 })),
      ws,
      ['x'],
      base(emit, signal),
    );
    await expect(execWithTimeout(failing, ws, ['x'], base(emit, signal))).rejects.toThrow('x');
    expect(getEventListeners(signal, 'abort')).toEqual([]);
  });
});
