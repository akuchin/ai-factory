import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuildTimeLimitError, ImageBuilds } from '../src/runner/docker-image-build';
import { lockFileText } from '../src/runner/tool-lock-file';
import type { ImageBuild, WorkspaceSpec } from '../src/runner/types';
import { AbortError } from '../src/util';
import { flagValues, scriptedDocker } from './helpers/fake-docker';
import { dockerRunner } from './helpers/runners';

const IMAGE = 'ai-factory-env-rust:new';
const DOCKER = `case "$1 $2" in
  "image inspect")
    [ -f "$d/inspect.err" ] && { cat "$d/inspect.err" >&2; exit 1; }
    [ -f "$d/labels" ] && { cat "$d/labels"; exit 0; }
    echo "Error response from daemon: No such image: x" >&2; exit 1 ;;
  "image ls") [ -f "$d/images" ] && cat "$d/images"; exit 0 ;;
  "image rm") [ -f "$d/rm.err" ] && { cat "$d/rm.err" >&2; exit 1; }; exit 0 ;;
esac
case "$1" in
  build) [ -f "$d/build.sh" ] && . "$d/build.sh"; exit 0 ;;
  ps) [ -f "$d/used-\${5#ancestor=}" ] && echo c1; exit 0 ;;
esac
case "$*" in
  *printenv*) echo /usr/bin ;;
  *FACTORY_TOOLS*) echo '{"path":"/opt/mise/bin","platform":"linux-x64","env":{}}' ;;
  run*) echo abcdef1234567890 ;;
esac
exit 0`;

const WAIT_IN_BUILD = 'echo $$ > "$d/build.pid"; while [ ! -f "$d/release" ]; do sleep 0.02; done';
const OLD = JSON.stringify({ 'ai-factory.built-at': '2000-01-01T00:00:00.000Z' });
const fresh = () => JSON.stringify({ 'ai-factory.built-at': new Date().toISOString() });

const BUILD: ImageBuild = { template: 'rust', dockerfile: 'FROM base\nRUN true\n', maxSeconds: 60, maxAgeDays: 30 };
const spec = (runId = 'run-1', build: Partial<ImageBuild> = {}): WorkspaceSpec => ({
  taskId: 1,
  runId,
  image: IMAGE,
  env: {},
  build: { ...BUILD, ...build },
});
const TOOLS: WorkspaceSpec['tools'] = {
  image: 'base-img',
  volume: 'factory-toolcache',
  tools: { java: 'zulu-21' },
  lock: lockFileText([
    { tool: 'java', request: 'zulu-21', version: '21', backend: 'core:java', platforms: {}, options: null },
  ]),
  lockPage: 'https://factory.test/settings/tools',
};

const setup = (files: Record<string, string> = {}) => scriptedDocker(DOCKER, { files });

function events() {
  const list: { level?: string; text?: string }[] = [];
  const phases: string[] = [];
  return {
    list,
    phases,
    emit: ((_: string, e: { level?: string; text?: string }) => void list.push(e)) as never,
    onSetup: (p: string) => void phases.push(p),
    warnings: () => list.filter((e) => e.level === 'warn').map((e) => e.text),
  };
}

const builds = (calls: string[][]) => calls.filter((c) => c[0] === 'build');

describe('the image of an environment', () => {
  afterEach(() => vi.useRealTimers());

  it('is built before the installer when it is not on the host', async () => {
    const docker = setup({ 'build.sh': 'echo "step one" >&2' });
    const ev = events();
    await docker.runner.start({ ...spec(), tools: TOOLS }, ev.emit, undefined, ev.onSetup);
    const calls = docker.calls();
    const at = (part: string) => calls.findIndex((c) => c.includes(part));
    expect(at('build')).toBeLessThan(at('printenv'));
    expect(at('build')).toBeGreaterThan(-1);
    expect(docker.read('build.stdin')).toBe(BUILD.dockerfile);
    expect(docker.find('build').at(-1)).toBe('-');
    expect(flagValues(docker.find('build'), '--label')).toContain('ai-factory.environment=rust');
    expect(ev.phases[0]).toBe('image_build');
    expect(ev.list.map((e) => e.text)).toContain('[image] step one');
  });

  it('is not built when it is on the host and not too old', async () => {
    const docker = setup({ labels: fresh() });
    const ev = events();
    await docker.runner.start(spec(), ev.emit, undefined, ev.onSetup);
    expect(builds(docker.calls())).toEqual([]);
    expect(ev.phases).not.toContain('image_build');
  });

  it('is not built when the inspection fails for another reason', async () => {
    const docker = setup({ 'inspect.err': 'ssh: connection lost' });
    await expect(docker.runner.start(spec(), events().emit)).rejects.toThrow(/connection lost/);
    expect(builds(docker.calls())).toEqual([]);
  });

  it('gets no secret of the run and of the factory', async () => {
    const docker = setup();
    const secret = 'deploy-key-value';
    const runner = dockerRunner({ env: { ...docker.env, DEPLOY_KEY_SOURCE: secret } });
    await runner.start({ ...spec(), env: { DEPLOY_KEY: secret } }, events().emit);
    const sent = [docker.find('build').join(' '), docker.read('build.env'), docker.read('build.stdin')].join('\n');
    expect(sent).not.toContain(secret);
    expect(docker.read('build.env')).toContain('BUILDX_CONFIG=');
  });

  it('is never pulled, and the installer image keeps the policy of the runner', async () => {
    const docker = setup();
    await dockerRunner({ env: docker.env, pull: 'always' }).start({ ...spec(), tools: TOOLS }, events().emit);
    expect(docker.find('run', 'printenv')).toContain('--pull=never');
    expect(docker.find('run', '--detach')).toContain('--pull=never');
    expect(docker.find('run', 'base-img')).toContain('--pull=always');
    expect(docker.find('build')).toContain('--pull');
  });

  it('keeps the policy of the runner for an image of the template', async () => {
    const docker = setup();
    const { build: _, ...plain } = spec();
    await dockerRunner({ env: docker.env, pull: 'always' }).start(plain, events().emit);
    expect(docker.find('run', '--detach')).toContain('--pull=always');
  });

  it('has one build for two runners with the same host, and a cancel of one does not stop it', async () => {
    const docker = setup({ 'build.sh': WAIT_IN_BUILD });
    const shared = new ImageBuilds();
    const runner = (name: string) => dockerRunner({ name, env: docker.env, builds: shared });
    const cancel = new AbortController();
    const first = runner('a').start(spec('run-a'), events().emit, cancel.signal);
    const cancelled = expect(first).rejects.toBeInstanceOf(AbortError);
    await vi.waitFor(() => expect(docker.exists('build.pid')).toBe(true));
    const joined = events();
    const second = runner('b').start(spec('run-b'), joined.emit, undefined, joined.onSetup);
    expect(joined.phases).toEqual(['image_build']);
    cancel.abort();
    await cancelled;
    expect(() => process.kill(Number(docker.read('build.pid')), 0)).not.toThrow();
    docker.write('release', '');
    await expect(second).resolves.toMatchObject({ runner: 'b' });
    expect(builds(docker.calls())).toHaveLength(1);
  });

  it('stops the build when no run waits for it', async () => {
    const docker = setup({ 'build.sh': WAIT_IN_BUILD });
    const cancel = new AbortController();
    const error = expect(docker.runner.start(spec(), events().emit, cancel.signal)).rejects.toBeInstanceOf(AbortError);
    await vi.waitFor(() => expect(docker.exists('build.pid')).toBe(true));
    cancel.abort();
    await error;
    await vi.waitFor(() => expect(() => process.kill(Number(docker.read('build.pid')), 0)).toThrow(/ESRCH/));
  });

  it('stops the run at a failed build with the template and the end of a long output', async () => {
    const docker = setup({
      'build.sh':
        'i=0; while [ $i -lt 2000 ]; do echo "line $i of the long output of the build" >&2; i=$((i+1)); done; echo "the cause" >&2; exit 1',
    });
    const error = await docker.runner.start({ ...spec(), tools: TOOLS }, events().emit).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/environment "rust" failed[\s\S]*the cause/);
    expect(docker.has('run')).toBe(false);
  });

  it('stops a build that is over its limit', async () => {
    const docker = setup({ 'build.sh': WAIT_IN_BUILD });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const error = docker.runner.start(spec(), events().emit).catch((e: unknown) => e);
    await vi.waitFor(() => expect(docker.exists('build.pid')).toBe(true));
    await vi.advanceTimersByTimeAsync(BUILD.maxSeconds * 1000);
    expect(await error).toBeInstanceOf(BuildTimeLimitError);
    expect(((await error) as Error).message).toMatch(/"rust" on runner test did not end in 1 minutes/);
    expect(docker.has('run')).toBe(false);
  });

  it('renews an old image with no cache, and uses the old one when this fails, with a pause', async () => {
    const docker = setup({ labels: OLD, 'build.sh': 'echo "apt is down" >&2; exit 1' });
    const ev = events();
    await docker.runner.start(spec(), ev.emit);
    expect(docker.find('build')).toEqual(expect.arrayContaining(['--pull', '--no-cache']));
    expect(docker.has('run', '--detach', IMAGE)).toBe(true);
    expect(ev.warnings()).toEqual([expect.stringMatching(/"rust"[\s\S]*apt is down/)]);
    await docker.runner.start(spec('run-2'), events().emit);
    expect(builds(docker.calls())).toHaveLength(1);
  });

  it('renews an image with no build time, with no pull when the policy is never', async () => {
    const docker = setup({ labels: 'null' });
    await dockerRunner({ env: docker.env, pull: 'never' }).start(spec(), events().emit);
    expect(docker.find('build')).toContain('--no-cache');
    expect(docker.find('build')).not.toContain('--pull');
  });

  const row = (id: string, repo: string, tag: string) => `${id}\t${repo}\t${tag}\n`;
  const REPO = 'ai-factory-env-rust';

  it('removes only the older images of the template that nothing uses', async () => {
    const docker = setup({
      images: [
        row('sha-new', REPO, 'new'),
        row('sha-old', REPO, 'old'),
        row('sha-dangling', '<none>', '<none>'),
        row('sha-used', REPO, 'used'),
        row('sha-reserved', REPO, 'reserved'),
        row('sha-other', 'my/image', 'latest'),
      ].join(''),
      'used-sha-used': '',
    });
    const shared = new ImageBuilds();
    shared.reserve('local', `${REPO}:reserved`);
    await dockerRunner({ env: docker.env, builds: shared }).start(spec(), events().emit);
    expect(docker.find('image', 'ls')).toContain('label=ai-factory.environment=rust');
    expect(docker.calls().filter((c) => c[0] === 'image' && c[1] === 'rm')).toEqual([
      ['image', 'rm', `${REPO}:old`],
      ['image', 'rm', 'sha-dangling'],
    ]);
  });

  it('starts the run with a warning when a removal fails', async () => {
    const docker = setup({ images: row('sha-old', REPO, 'old'), 'rm.err': 'image is in use' });
    const ev = events();
    await expect(docker.runner.start(spec(), ev.emit)).resolves.toMatchObject({ runId: 'run-1' });
    expect(ev.warnings()).toEqual([expect.stringContaining('image is in use')]);
  });
});
