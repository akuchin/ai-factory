import { describe, expect, it } from 'vitest';
import { parseFreePercent, parseImageRef } from '../src/runner/docker-disk';
import { DIND_IMAGE } from '../src/runner/docker-dind';
import type { DiskPlan } from '../src/runner/types';
import { scriptedDocker } from './helpers/fake-docker';
import { dockerRunner } from './helpers/runners';

const DOCKER = `case "$1 $2" in
  "image ls") cat "$d/images" ;;
  "volume ls") cat "$d/volumes" ;;
  "volume rm") [ -f "$d/used-$3" ] && { echo "Error: volume is in use - [c1]" >&2; exit 1; } ;;
  "run --rm") [ -f "$d/df.err" ] && { cat "$d/df.err" >&2; exit 125; } ;;
esac
exit 0`;

const BASE = 'ghcr.io/you/ai-factory-base';
const PLAN: DiskPlan = {
  probeImage: `${BASE}:1`,
  images: [`${BASE}:1`, 'ai-factory-env-rust:new', 'node:24'],
  toolVolume: 'tools',
  cacheVolumes: ['cargo'],
  buildCacheDays: 7,
};
const digest = (c: string) => `sha256:${c.repeat(64)}`;
const IMAGES = [
  ['i1', BASE, '1', digest('1')],
  ['i1', BASE, '<none>', digest('1')],
  ['i2', BASE, '<none>', digest('2')],
  ['i3', 'ai-factory-env-rust', 'new', '<none>'],
  ['i4', 'ai-factory-env-rust', 'old', '<none>'],
  ['i5', 'ai-factory-env-gone', 'x', '<none>'],
  ['i6', 'node', '24', '<none>'],
  ['i7', 'node', '22', '<none>'],
  ['i8', 'postgres', '18', '<none>'],
  ['i9', 'docker', '20-dind', '<none>'],
  ['i10', ...DIND_IMAGE.split(':'), '<none>'],
  ['i11', 'docker', 'cli', '<none>'],
];

function setup(host: string, files: Record<string, string> = {}) {
  const docker = scriptedDocker(DOCKER, {
    files: {
      images: IMAGES.map((r) => r.join('\t')).join('\n'),
      volumes: 'tools\ncargo\nfactory-cache-gone\npgdata\n',
      ...files,
    },
  });
  const { disk } = dockerRunner({ host, env: docker.env });
  const removed = (kind: string) =>
    docker
      .calls()
      .filter((c) => c[0] === kind && c[1] === 'rm')
      .map((c) => c[2]);
  return { docker, disk, removed };
}

describe('the removal of old images', () => {
  const ownOnly = [`${BASE}@${digest('2')}`, 'ai-factory-env-rust:old', 'ai-factory-env-gone:x'];

  it('keeps the images of other programs on the local host, and its build cache', async () => {
    const { docker, disk, removed } = setup('local');
    await disk.tidy(PLAN);
    expect(removed('image')).toEqual(ownOnly);
    expect(docker.find('image', 'prune')).toContain('label=ai-factory.environment');
    expect(docker.has('builder')).toBe(false);
  });

  it('removes also the old versions of all configured images on a remote host', async () => {
    const { docker, disk, removed } = setup('ssh://runner@host');
    await disk.tidy(PLAN);
    expect(removed('image')).toEqual([...ownOnly, 'node:22', 'docker:20-dind']);
    expect(docker.find('builder', 'prune')).toContain('until=168h');
  });
});

describe('the removal of caches', () => {
  it('goes from the cheap cache to the expensive one, and skips a used volume and the data of others', async () => {
    const { docker, disk, removed } = setup('ssh://runner@host', { 'used-tools': '' });
    let steps = 0;
    for await (const _ of disk.reclaim(PLAN)) steps++;
    expect(docker.find('builder', 'prune')).not.toContain('--filter');
    expect(removed('volume')).toEqual(['tools', 'factory-cache-gone', 'cargo']);
    expect(steps).toBe(3);
  });

  it('stops when the caller has sufficient space', async () => {
    const { disk, removed } = setup('local');
    for await (const _ of disk.reclaim(PLAN)) break;
    expect(removed('volume')).toEqual(['tools']);
  });
});

describe('the free disk space', () => {
  it('counts only the space that a user can write', () => {
    const df = 'Filesystem 1024-blocks Used Available Capacity Mounted on\noverlay 1000 720 180 80% /\n';
    expect(parseFreePercent(df)).toBe(20);
    expect(() => parseFreePercent('no table')).toThrow(/free disk space/);
  });

  it('is zero when Docker has no space for the container, and an error for another reason', async () => {
    const full = setup('local', { 'df.err': 'mkdir /var/lib/docker/x: no space left on device' });
    expect(await full.disk.freePercent(PLAN)).toBe(0);
    const broken = setup('local', { 'df.err': 'ssh: connection lost' });
    await expect(broken.disk.freePercent(PLAN)).rejects.toThrow(/connection lost/);
  });
});

describe('an image reference', () => {
  it.each([
    ['localhost:5000/a/b', { repository: 'localhost:5000/a/b', tag: 'latest', digest: null }],
    ['docker.io/library/node:24', { repository: 'node', tag: '24', digest: null }],
    ['ghcr.io/a/b:1@sha256:ff', { repository: 'ghcr.io/a/b', tag: '1', digest: 'sha256:ff' }],
  ])('%s has the names that "docker image ls" shows', (text, ref) => {
    expect(parseImageRef(text)).toEqual(ref);
  });
});
