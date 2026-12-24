import { afterEach, describe, expect, it, vi } from 'vitest';
import { AbortError } from '../src/util';
import { flagValues, scriptedDocker } from './helpers/fake-docker';

const REPLY_FROM_FILES = `c="$1"
[ -f "$d/$c.out" ] && cat "$d/$c.out"
[ -f "$d/$c.err" ] && cat "$d/$c.err" >&2
[ -f "$d/$c.code" ] && exit "$(cat "$d/$c.code")"
exit 0`;

const setup = (files: Record<string, string>) => scriptedDocker(REPLY_FROM_FILES, { files });
const spec = (docker = false) => ({ taskId: 1, runId: 'run-1', image: 'img', env: {}, docker });
function events() {
  const list: { level?: string; text?: string }[] = [];
  return { list, emit: ((_: string, e: { level?: string; text?: string }) => void list.push(e)) as never };
}

describe('DockerRunner.start', () => {
  afterEach(() => vi.useRealTimers());

  it('removes the container of a failed docker run', async () => {
    const docker = setup({ 'run.code': '125', 'run.err': 'boom', 'ps.out': 'abc123\tbridge\n' });
    await expect(docker.runner.start(spec(), events().emit)).rejects.toThrow(/boom/);
    expect(docker.has('ps', 'label=ai-factory.run=run-1')).toBe(true);
    expect(docker.has('rm', 'abc123')).toBe(true);
  });

  it('does not hide the start error with a cleanup error', async () => {
    const docker = setup({ 'run.code': '125', 'run.err': 'boom', 'ps.code': '1', 'ps.err': 'ps broke' });
    const ev = events();
    await expect(docker.runner.start(spec(), ev.emit)).rejects.toThrow(/boom/);
    expect(ev.list.some((e) => e.level === 'warn' && /ps broke/.test(e.text ?? ''))).toBe(true);
  });

  it('starts no docker command with an aborted signal', async () => {
    const docker = setup({});
    await expect(docker.runner.start(spec(), events().emit, AbortSignal.abort())).rejects.toBeInstanceOf(AbortError);
    expect(docker.calls()).toEqual([]);
  });

  it('ends the wait for the sidecar at a cancel and removes the run', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const docker = setup({ 'exec.code': '1', 'inspect.out': 'true\n', 'ps.out': 'side1\tbridge\n' });
    const controller = new AbortController();
    const error = docker.runner.start(spec(true), events().emit, controller.signal).then(
      () => null,
      (e: unknown) => e,
    );
    await vi.waitFor(
      () => {
        expect(docker.has('inspect')).toBe(true);
        expect(docker.alive()).toBe(false);
      },
      { timeout: 10_000 },
    );
    controller.abort();
    expect(await error).toBeInstanceOf(AbortError);
    expect(docker.has('rm', 'side1')).toBe(true);
  }, 15_000);

  it('fails without a wait when the sidecar stopped, and removes the run', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const docker = setup({ 'exec.code': '1', 'inspect.out': 'false\n', 'ps.out': 'side1\tbridge\n' });
    await expect(docker.runner.start(spec(true), events().emit)).rejects.toThrow(/stopped before it was ready/);
    expect(docker.has('rm', 'side1')).toBe(true);
  }, 15_000);

  it('gives the Docker daemon of the sidecar to the agent container, which has no privileges', async () => {
    const docker = setup({ 'run.out': 'abcdef1234567890\n' });
    const ws = await docker.runner.start(spec(true), events().emit, new AbortController().signal);
    expect(ws).toEqual({ id: 'abcdef123456', runner: 'test', runId: 'run-1' });
    const sidecar = docker.find('run', '--privileged');
    const agent = docker.find('run', 'img');
    const [network = 'no network'] = flagValues(sidecar, '--network');
    const [alias = 'no alias'] = flagValues(sidecar, '--network-alias');
    expect(docker.has('network', 'create', network)).toBe(true);
    expect(flagValues(agent, '--network')).toEqual([network]);
    expect(flagValues(agent, '--env')).toContain(`DOCKER_HOST=tcp://${alias}:2375`);
    expect(agent).not.toContain('--privileged');
    expect(agent.join(' ')).not.toContain('docker.sock');
  });

  it('limits the memory of the agent container and of the sidecar, with no swap above the limit', async () => {
    const files = { 'run.out': 'abcdef1234567890\n' };
    const limited = scriptedDocker(REPLY_FROM_FILES, { files, memory: '6g' });
    await limited.runner.start(spec(true), events().emit);
    for (const container of [limited.find('run', '--privileged'), limited.find('run', 'img')]) {
      expect(flagValues(container, '--memory')).toEqual(['6g']);
      expect(flagValues(container, '--memory-swap')).toEqual(['6g']);
    }
  });
});
