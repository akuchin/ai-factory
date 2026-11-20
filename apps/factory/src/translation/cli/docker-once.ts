import { spawn } from 'node:child_process';
import { AbortError } from '../../util';

export interface RunOnceOptions {
  stdin: string;
  /** Added to the environment of the docker process. Values for `--env NAME` options go here, not in the arguments. */
  env: Record<string, string>;
  maxSeconds: number;
  signal?: AbortSignal;
  /** The container name: a timeout or an abort stops the container with `docker rm -f`. */
  containerName: string;
}

export interface RunOnceResult {
  exitCode: number;
  stdout: string;
  stderrTail: string[];
  timedOut: boolean;
}

const STDERR_TAIL_LINES = 5;
const STDERR_MAX_CHARS = 64_000;

function removeContainer(name: string): void {
  const rm = spawn('docker', ['rm', '-f', name], { stdio: 'ignore' });
  rm.on('error', () => undefined);
}

/** A timeout gives `timedOut: true`. An abort of the caller throws. */
export function runOnce(args: string[], o: RunOnceOptions): Promise<RunOnceResult> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new AbortError());
    const child = spawn('docker', args, { env: { ...process.env, ...o.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    const stop = () => {
      removeContainer(o.containerName);
      child.kill('SIGTERM');
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, o.maxSeconds * 1000);
    const onAbort = () => {
      aborted = true;
      stop();
    };
    o.signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
    };
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => {
      if (stderr.length < STDERR_MAX_CHARS) stderr += c.toString('utf8');
    });
    child.on('error', (err) => {
      cleanup();
      reject(new Error(`Cannot start the docker command: ${err.message}`));
    });
    child.on('close', (code) => {
      cleanup();
      if (aborted) return reject(new AbortError());
      const lines = stderr.split('\n').filter((l) => l.trim());
      resolve({
        exitCode: timedOut ? -1 : (code ?? 1),
        stdout: Buffer.concat(out).toString('utf8'),
        stderrTail: lines.slice(-STDERR_TAIL_LINES),
        timedOut,
      });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(o.stdin);
  });
}
