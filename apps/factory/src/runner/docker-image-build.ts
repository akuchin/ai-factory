import { createHash } from 'node:crypto';
import type { Emit } from '@ai-factory/shared';
import { AbortError, errorMessage } from '../util';
import { type DockerCli, lastLines, type PullPolicy, stdoutRows, stdoutText } from './docker-cli';
import type { ImageBuild, SetupProgress } from './types';

export const TEMPLATE_LABEL = 'ai-factory.environment';
const BUILT_AT_LABEL = 'ai-factory.built-at';
const ERROR_LINES = 20;
const RENEWAL_PAUSE_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const UNNAMED = '<none>';

export class BuildTimeLimitError extends Error {}

export const ENVIRONMENT_REPOSITORY = 'ai-factory-env-';

const repositoryOf = (template: string): string => `${ENVIRONMENT_REPOSITORY}${template}`;

export function environmentImage(template: string, dockerfile: string): string {
  const hash = createHash('sha256').update(dockerfile).digest('hex').slice(0, 16);
  return `${repositoryOf(template)}:${hash}`;
}

interface Waiter {
  emit: Emit;
  onSetup?: SetupProgress;
}

interface Operation {
  abort: AbortController;
  waiters: Set<Waiter>;
  building: boolean;
  done: Promise<void>;
}

interface Request {
  cli: DockerCli;
  host: string;
  runner: string;
  pull: PullPolicy;
  image: string;
  build: ImageBuild;
}

const keyOf = (host: string, image: string): string => `${host}\n${image}`;

function log(op: Operation, level: 'info' | 'warn', text: string): void {
  for (const w of op.waiters) w.emit('runner', { type: 'log', level, text });
}

export class ImageBuilds {
  private readonly active = new Map<string, Operation>();
  private readonly reserved = new Map<string, number>();
  private readonly failedRenewals = new Map<string, number>();

  reserve(host: string, image: string): () => void {
    const key = keyOf(host, image);
    this.reserved.set(key, (this.reserved.get(key) ?? 0) + 1);
    return () => {
      const left = (this.reserved.get(key) ?? 1) - 1;
      if (left > 0) this.reserved.set(key, left);
      else this.reserved.delete(key);
    };
  }

  isReserved(host: string, image: string): boolean {
    return this.reserved.has(keyOf(host, image));
  }

  ensure(request: Request, waiter: Waiter, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new AbortError());
    const key = keyOf(request.host, request.image);
    const running = this.active.get(key);
    const op = running ?? this.open();
    op.waiters.add(waiter);
    if (running) {
      waiter.emit('runner', {
        type: 'log',
        level: 'info',
        text: `Another run prepares the image ${request.image} on ${request.host}. This run waits for it.`,
      });
      if (op.building) waiter.onSetup?.('image_build');
    } else {
      this.active.set(key, op);
      op.done = this.run(op, request).finally(() => {
        if (this.active.get(key) === op) this.active.delete(key);
      });
    }
    return new Promise<void>((resolve, reject) => {
      const leave = () => {
        signal?.removeEventListener('abort', onAbort);
        op.waiters.delete(waiter);
      };
      const onAbort = () => {
        leave();
        if (op.waiters.size === 0) {
          if (this.active.get(key) === op) this.active.delete(key);
          op.abort.abort();
        }
        reject(new AbortError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      op.done.then(
        () => {
          leave();
          resolve();
        },
        (err) => {
          leave();
          reject(err);
        },
      );
    });
  }

  private open(): Operation {
    return { abort: new AbortController(), waiters: new Set(), building: false, done: Promise.resolve() };
  }

  private async run(op: Operation, request: Request): Promise<void> {
    const { host, image, build } = request;
    const builtAt = await this.inspect(op, request);
    const exists = builtAt !== null;
    if (exists && Date.now() - builtAt <= build.maxAgeDays * DAY_MS) return;
    const key = keyOf(host, image);
    const failedAt = this.failedRenewals.get(key);
    if (exists && failedAt !== undefined && Date.now() - failedAt < RENEWAL_PAUSE_MS) return;
    op.building = true;
    for (const w of op.waiters) w.onSetup?.('image_build');
    try {
      await this.build(op, request, exists);
    } catch (err) {
      if (op.abort.signal.aborted || !exists) throw err;
      this.failedRenewals.set(key, Date.now());
      log(
        op,
        'warn',
        `Cannot build the image of the environment "${build.template}" again. The run uses the old image. ${errorMessage(err)}`,
      );
      return;
    }
    this.failedRenewals.delete(key);
    await this.removeOlder(op, request);
  }

  private async inspect(op: Operation, { cli, image }: Request): Promise<number | null> {
    const r = await cli.call(['image', 'inspect', '--format', '{{json .Config.Labels}}', image], {
      signal: op.abort.signal,
    });
    if (op.abort.signal.aborted) throw new AbortError();
    if (r.exitCode !== 0) {
      if (/no such image/i.test(r.stderr)) return null;
      throw new Error(`Cannot inspect the image ${image}: ${r.stderr.trim()}`);
    }
    const labels = JSON.parse(stdoutText(r).trim() || 'null') as Record<string, string> | null;
    const builtAt = Date.parse(labels?.[BUILT_AT_LABEL] ?? '');
    return Number.isNaN(builtAt) ? Number.NEGATIVE_INFINITY : builtAt;
  }

  private async build(op: Operation, request: Request, renewal: boolean): Promise<void> {
    const { cli, host, runner, pull, image, build } = request;
    const pulls = renewal ? pull !== 'never' : pull === 'always';
    const flags = [...(pulls ? ['--pull'] : []), ...(renewal ? ['--no-cache'] : [])];
    const args = [
      'build',
      '--progress=plain',
      '--load',
      '--tag',
      image,
      '--label',
      `${TEMPLATE_LABEL}=${build.template}`,
      '--label',
      `${BUILT_AT_LABEL}=${new Date().toISOString()}`,
      ...flags,
      '-',
    ];
    log(op, 'info', `Building the image ${image} of the environment "${build.template}" on ${host}.`);
    const started = Date.now();
    const tail: string[] = [];
    const onLine = (line: string) => {
      if (!line.trim()) return;
      tail.push(line);
      if (tail.length > ERROR_LINES) tail.shift();
      log(op, 'info', `[image] ${line}`);
    };
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), build.maxSeconds * 1000);
    let exitCode: number;
    try {
      const r = await cli.call(args, {
        input: Buffer.from(build.dockerfile),
        signal: AbortSignal.any([op.abort.signal, limit.signal]),
        timeout: false,
        cleanEnv: true,
        onStdout: onLine,
        onStderr: onLine,
      });
      exitCode = r.exitCode;
    } finally {
      clearTimeout(timer);
    }
    if (op.abort.signal.aborted) throw new AbortError();
    const name = `The build of the image of the environment "${build.template}"`;
    const output = lastLines(tail.join('\n'), ERROR_LINES);
    if (limit.signal.aborted) {
      throw new BuildTimeLimitError(
        `${name} on runner ${runner} did not end in ${build.maxSeconds / 60} minutes. Last output:\n${output}`,
      );
    }
    if (exitCode !== 0) throw new Error(`${name} failed on runner ${runner} (exit code ${exitCode}):\n${output}`);
    log(op, 'info', `Built the image ${image} in ${Math.round((Date.now() - started) / 1000)} s.`);
  }

  private async removeOlder(op: Operation, { cli, host, image, build }: Request): Promise<void> {
    const signal = op.abort.signal;
    const repository = repositoryOf(build.template);
    try {
      const listed = await cli.must(
        [
          'image',
          'ls',
          '--no-trunc',
          '--filter',
          `label=${TEMPLATE_LABEL}=${build.template}`,
          '--format',
          '{{.ID}}\t{{.Repository}}\t{{.Tag}}',
        ],
        { signal },
      );
      const rows = stdoutRows(listed).map(([id = '', repo = '', tag = '']) => ({ id, repo, tag }));
      const current = rows.find((r) => `${r.repo}:${r.tag}` === image)?.id;
      for (const { id, repo, tag } of rows) {
        if (id === current || (repo !== repository && repo !== UNNAMED)) continue;
        const ref = repo === UNNAMED || tag === UNNAMED ? id : `${repo}:${tag}`;
        const users = await cli.must(['ps', '--all', '--quiet', '--filter', `ancestor=${id}`], { signal });
        if (stdoutText(users).trim() || this.isReserved(host, ref)) continue;
        const removed = await cli.call(['image', 'rm', ref], { signal });
        if (removed.exitCode !== 0) log(op, 'warn', `Cannot remove the old image ${ref}: ${removed.stderr.trim()}`);
        else log(op, 'info', `Removed the old image ${ref}.`);
      }
    } catch (err) {
      if (signal.aborted) throw new AbortError();
      log(op, 'warn', `Cannot remove the old images of the environment "${build.template}": ${errorMessage(err)}`);
    }
  }
}
