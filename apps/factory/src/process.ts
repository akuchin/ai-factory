import { spawn } from 'node:child_process';
import { AbortError } from './util';

interface ProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdin?: string | Uint8Array;
  signal?: AbortSignal;
  timeoutMs?: number;
  killGraceMs?: number;
  onStop?: () => void;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
  stderrLimit?: number;
  pauseOutput?: () => Promise<void> | null;
}

export interface ProcessResult {
  exitCode: number;
  stdout: Buffer;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
}

function lineSplitter(onLine: (line: string) => void) {
  let rest = '';
  return {
    push(chunk: Buffer) {
      const parts = (rest + chunk.toString('utf8')).split('\n');
      rest = parts.pop() ?? '';
      for (const p of parts) onLine(p.replace(/\r$/, ''));
    },
    end() {
      if (rest) onLine(rest);
      rest = '';
    },
  };
}

export function runProcess(command: string, args: string[], o: ProcessOptions = {}): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new AbortError());
    const child = spawn(command, args, {
      cwd: o.cwd,
      env: o.env,
      stdio: [o.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    const stdoutLines = o.onStdout ? lineSplitter(o.onStdout) : null;
    const stderrLines = o.onStderr ? lineSplitter(o.onStderr) : null;
    let finished = false;
    let killTimer: NodeJS.Timeout | null = null;
    let closeTimer: NodeJS.Timeout | null = null;
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    let paused = false;
    const resume = () => {
      if (!paused) return;
      paused = false;
      child.stdout?.resume();
      child.stderr?.resume();
    };
    const holdBack = () => {
      const wait = paused || aborted || timedOut ? null : o.pauseOutput?.();
      if (!wait) return;
      paused = true;
      child.stdout?.pause();
      child.stderr?.pause();
      void wait.then(resume);
    };
    const stop = () => {
      resume();
      o.onStop?.();
      child.kill('SIGTERM');
      const grace = o.killGraceMs;
      if (grace === undefined || killTimer) return;
      killTimer = setTimeout(() => {
        if (exited()) finish(child.exitCode);
        else child.kill('SIGKILL');
      }, grace);
    };
    const timer =
      o.timeoutMs === undefined
        ? null
        : setTimeout(() => {
            timedOut = true;
            stop();
          }, o.timeoutMs);
    const onAbort = () => {
      aborted = true;
      stop();
    };
    o.signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (closeTimer) clearTimeout(closeTimer);
      o.signal?.removeEventListener('abort', onAbort);
    };
    child.stdout?.on('data', (c: Buffer) => {
      if (stdoutLines) stdoutLines.push(c);
      else out.push(c);
      holdBack();
    });
    child.stderr?.on('data', (c: Buffer) => {
      if (o.stderrLimit === undefined || stderr.length < o.stderrLimit) stderr += c.toString('utf8');
      stderrLines?.push(c);
      holdBack();
    });
    child.on('error', (err) => {
      cleanup();
      reject(err);
    });
    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      cleanup();
      child.stdout?.destroy();
      child.stderr?.destroy();
      stdoutLines?.end();
      stderrLines?.end();
      resolve({ exitCode: code ?? 1, stdout: Buffer.concat(out), stderr, timedOut, aborted });
    };
    child.on('close', finish);
    child.on('exit', (code) => {
      // why: A child of the client can keep the output open. Then `close` does not come.
      if ((aborted || timedOut) && o.killGraceMs !== undefined)
        closeTimer = setTimeout(() => finish(code), o.killGraceMs);
    });
    child.stdin?.on('error', () => undefined);
    if (o.stdin !== undefined) child.stdin?.end(o.stdin);
  });
}
