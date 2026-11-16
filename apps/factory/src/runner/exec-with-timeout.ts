import type { Emit } from '@ai-factory/shared';
import { AbortError } from '../util';
import type { ExecOptions, Runner, Workspace } from './types';

export interface ExecWithTimeoutOptions {
  maxSeconds: number;
  /** The parent signal of the run. */
  signal: AbortSignal;
  emit: Emit;
  /** The prefix of each log line, for example "check" or "prepare". */
  prefix: string;
  tailLines: number;
  env?: Record<string, string>;
  skipBlankLines?: boolean;
  simulate?: ExecOptions['simulate'];
}

export interface ExecWithTimeoutResult {
  exitCode: number;
  timedOut: boolean;
  tail: string[];
  seconds: number;
}

/**
 * Runs a command in the workspace with a time limit. It logs each output line and keeps the last lines.
 * A time limit gives the exit code -1 (the Docker runner can resolve with the code of the killed process).
 * When the parent signal aborts, it throws.
 */
export async function execWithTimeout(
  runner: Runner,
  workspace: Workspace,
  cmd: string[],
  o: ExecWithTimeoutOptions,
): Promise<ExecWithTimeoutResult> {
  if (o.signal.aborted) throw new AbortError();
  const tail: string[] = [];
  const keep = (level: 'info' | 'warn') => (line: string) => {
    if (o.skipBlankLines && !line.trim()) return;
    o.emit('runner', { type: 'log', level, text: `[${o.prefix}] ${line}` });
    tail.push(line);
    if (tail.length > o.tailLines) tail.shift();
  };
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, o.maxSeconds * 1000);
  const onParent = () => ac.abort();
  o.signal.addEventListener('abort', onParent, { once: true });
  const started = Date.now();
  let exitCode = -1;
  try {
    ({ exitCode } = await runner.exec(workspace, cmd, {
      signal: ac.signal,
      env: o.env,
      onStdout: keep('info'),
      onStderr: keep('warn'),
      ...(o.simulate ? { simulate: o.simulate } : {}),
    }));
  } catch (err) {
    if (o.signal.aborted || !timedOut) throw err;
  } finally {
    clearTimeout(timer);
    o.signal.removeEventListener('abort', onParent);
  }
  if (o.signal.aborted) throw new AbortError();
  return { exitCode: timedOut ? -1 : exitCode, timedOut, tail, seconds: Math.round((Date.now() - started) / 1000) };
}
