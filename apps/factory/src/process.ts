import { spawn } from 'node:child_process';
import { AbortError } from './util';

interface ProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdin?: string | Uint8Array;
  signal?: AbortSignal;
  timeoutMs?: number;
  onStop?: () => void;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
  stderrLimit?: number;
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
    const stop = () => {
      o.onStop?.();
      child.kill('SIGTERM');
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
      o.signal?.removeEventListener('abort', onAbort);
    };
    child.stdout?.on('data', (c: Buffer) => {
      if (stdoutLines) stdoutLines.push(c);
      else out.push(c);
    });
    child.stderr?.on('data', (c: Buffer) => {
      if (o.stderrLimit === undefined || stderr.length < o.stderrLimit) stderr += c.toString('utf8');
      stderrLines?.push(c);
    });
    child.on('error', (err) => {
      cleanup();
      reject(err);
    });
    child.on('close', (code) => {
      cleanup();
      stdoutLines?.end();
      stderrLines?.end();
      resolve({ exitCode: code ?? 1, stdout: Buffer.concat(out), stderr, timedOut, aborted });
    });
    child.stdin?.on('error', () => undefined);
    if (o.stdin !== undefined) child.stdin?.end(o.stdin);
  });
}
