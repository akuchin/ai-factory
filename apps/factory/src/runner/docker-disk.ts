import { errorMessage, log } from '../util';
import { type DockerCli, lastLines, type PullPolicy, stdoutRows, stdoutText } from './docker-cli';
import { DIND_IMAGE } from './docker-dind';
import { ENVIRONMENT_REPOSITORY, type ImageBuilds, TEMPLATE_LABEL } from './docker-image-build';
import { listLabeledRuns, removeRun, TASK_LABEL } from './docker-objects';
import type { DiskPlan, RunnerDisk } from './types';

const COMMAND_LIMIT_MS = 10 * 60_000;
const CACHE_VOLUME_PREFIX = 'factory-cache-';
const NONE = '<none>';

interface ImageRef {
  repository: string;
  tag: string;
  digest: string | null;
}

export function parseImageRef(text: string): ImageRef {
  const [name = '', digest = null] = text.replace(/^docker\.io\/(library\/)?/, '').split('@');
  const colon = name.lastIndexOf(':');
  if (colon <= name.lastIndexOf('/')) return { repository: name, tag: 'latest', digest };
  return { repository: name.slice(0, colon), tag: name.slice(colon + 1), digest };
}

export function parseFreePercent(output: string): number {
  const [, , used, available] = (output.trim().split('\n').at(-1) ?? '').split(/\s+/).map(Number);
  if (used === undefined || available === undefined || !(used + available > 0))
    throw new Error(`Cannot read the free disk space: ${lastLines(output, 3)}`);
  return (available / (used + available)) * 100;
}

export class DockerDisk implements RunnerDisk {
  private readonly shared: boolean;

  constructor(
    private readonly cli: DockerCli,
    private readonly runner: string,
    private readonly host: string,
    private readonly pull: PullPolicy,
    private readonly builds: Pick<ImageBuilds, 'isReserved'>,
  ) {
    this.shared = host === 'local';
  }

  async freePercent(plan: DiskPlan): Promise<number> {
    const pull = this.pull === 'never' ? 'never' : 'missing';
    const r = await this.run([
      'run',
      '--rm',
      `--pull=${pull}`,
      '--network',
      'none',
      '--entrypoint',
      'df',
      plan.probeImage,
      '-Pk',
      '/',
    ]);
    if (r.exitCode === 0) return parseFreePercent(stdoutText(r));
    if (/no space left on device/i.test(r.stderr)) return 0;
    throw new Error(`Cannot read the free disk space: ${lastLines(r.stderr, 3)}`);
  }

  async removeLeftRuns(): Promise<void> {
    const runs = new Set((await listLabeledRuns(this.cli, TASK_LABEL)).map((r) => r.runId));
    for (const runId of runs) {
      await this.attempt(`the left containers of the run ${runId}`, async () => {
        await removeRun(this.cli, runId, AbortSignal.timeout(COMMAND_LIMIT_MS));
        return true;
      });
    }
  }

  async tidy(plan: DiskPlan): Promise<void> {
    await this.attempt('old images', () => this.removeOldImages(plan));
    const filter = this.shared ? ['--filter', `label=${TEMPLATE_LABEL}`] : [];
    await this.prune('untagged images', ['image', 'prune', '--force', ...filter]);
    if (!this.shared) {
      const until = `until=${plan.buildCacheDays * 24}h`;
      await this.prune('the old build cache', ['builder', 'prune', '--all', '--force', '--filter', until]);
    }
  }

  async *reclaim(plan: DiskPlan): AsyncGenerator<void> {
    if (!this.shared) {
      await this.prune('the build cache', ['builder', 'prune', '--all', '--force']);
      yield;
    }
    const existing = stdoutText(await this.must(['volume', 'ls', '--quiet']))
      .split('\n')
      .filter(Boolean);
    const unused = existing.filter((v) => v.startsWith(CACHE_VOLUME_PREFIX) && !plan.cacheVolumes.includes(v));
    const volumes = [plan.toolVolume, ...unused, ...plan.cacheVolumes].filter((v) => existing.includes(v));
    for (const volume of volumes) {
      if (await this.attempt(`the cache volume ${volume}`, () => this.remove('volume', volume))) yield;
    }
  }

  private async removeOldImages(plan: DiskPlan): Promise<boolean> {
    const listed = await this.must([
      'image',
      'ls',
      '--all',
      '--no-trunc',
      '--digests',
      '--format',
      '{{.ID}}\t{{.Repository}}\t{{.Tag}}\t{{.Digest}}',
    ]);
    const rows = stdoutRows(listed).map(([id = '', repository = '', tag = '', digest = '']) => ({
      id,
      repository,
      tag,
      digest,
    }));
    const wanted = [...plan.images, DIND_IMAGE].map(parseImageRef);
    const isWanted = (row: (typeof rows)[number]) =>
      wanted.some((w) => w.repository === row.repository && (w.digest ? w.digest === row.digest : w.tag === row.tag));
    const keptIds = new Set(rows.filter(isWanted).map((r) => r.id));
    const configured = new Set(plan.images.map((i) => parseImageRef(i).repository));
    const dind = parseImageRef(DIND_IMAGE).repository;
    const isOurs = ({ repository, tag }: (typeof rows)[number]) => {
      if (repository.startsWith(ENVIRONMENT_REPOSITORY)) return true;
      if (this.shared) return tag === NONE && configured.has(repository) && /(^|\/)ai-factory-[^/]+$/.test(repository);
      return configured.has(repository) || (repository === dind && tag.endsWith('-dind'));
    };
    const refs = rows
      .filter((r) => isOurs(r) && !keptIds.has(r.id))
      .flatMap((r) => {
        if (r.tag !== NONE) return [`${r.repository}:${r.tag}`];
        return r.digest.startsWith('sha256:') ? [`${r.repository}@${r.digest}`] : [];
      });
    for (const ref of new Set(refs)) {
      if (this.builds.isReserved(this.host, ref)) continue;
      await this.attempt(`the old image ${ref}`, () => this.remove('image', ref));
    }
    return false;
  }

  private async remove(kind: 'image' | 'volume', name: string): Promise<boolean> {
    const r = await this.run([kind, 'rm', name]);
    if (r.exitCode === 0) return true;
    if (/in use|is using|being used|no such/i.test(r.stderr)) return false;
    throw new Error(r.stderr.trim());
  }

  private async prune(what: string, args: string[]): Promise<void> {
    await this.attempt(what, async () => {
      const total = stdoutText(await this.must(args)).match(/^Total(?: reclaimed space)?:\s*(.+)$/m)?.[1];
      return total !== undefined && !/^0\s*B$/.test(total.trim());
    });
  }

  private async attempt(what: string, action: () => Promise<boolean>): Promise<boolean> {
    try {
      const removed = await action();
      if (removed) log('disk', `Runner ${this.runner}: removed ${what}.`);
      return removed;
    } catch (err) {
      log('disk', `Runner ${this.runner}: cannot remove ${what}: ${errorMessage(err)}`);
      return false;
    }
  }

  private run(args: string[]) {
    return this.cli.call(args, { signal: AbortSignal.timeout(COMMAND_LIMIT_MS), timeout: false, cleanEnv: true });
  }

  private must(args: string[]) {
    return this.cli.must(args, { signal: AbortSignal.timeout(COMMAND_LIMIT_MS), timeout: false, cleanEnv: true });
  }
}
