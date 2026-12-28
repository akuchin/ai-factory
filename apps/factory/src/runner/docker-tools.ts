import type { Emit } from '@ai-factory/shared';
import { loadScript } from '../scripts';
import { AbortError } from '../util';
import { type DockerCli, lastLines, type PullPolicy, stdoutText } from './docker-cli';
import { parseLockFile } from './tool-lock-file';
import { type LockToolsOptions, TOOLS_DIR, type ToolLock, type ToolsSpec } from './types';

const AGENT_UID = 1000;
const TOOLS_OUT = '/out';
const TOOLS_PROJECT = '/tmp/factory-tools';

// why: install-tools.sh holds a flock on the tools volume. Mise does not wait for a parallel install of an aqua tool,
// so a second install can end before the files are there.
const TOOLS_SCRIPT = loadScript('install-tools.sh', { TOOLS_DIR, TOOLS_OUT, TOOLS_PROJECT, AGENT_UID });
const LOCK_SCRIPT = loadScript('lock-tools.sh', { TOOLS_PROJECT });

function parseToolsPlatform(stdout: string): string {
  const last = stdout.trim().split('\n').at(-1) ?? '';
  try {
    const parsed = JSON.parse(last) as { platform?: unknown };
    return typeof parsed.platform === 'string' ? parsed.platform : '';
  } catch {
    return '';
  }
}

function lockMismatchError(stderr: string, tools: string[], lockPage: string): Error | null {
  const line = stderr
    .trim()
    .split('\n')
    .filter((l) => /checksum|lockfile/i.test(l))
    .at(-1);
  if (line === undefined) return null;
  const named = tools.find((t) => line.includes(t));
  return new Error(`The tool ${named ?? tools.join(', ')} does not match its lock: ${line.trim()}. See ${lockPage}.`);
}

export function toolsToml(tools: Record<string, string>): string {
  const lines = Object.entries(tools).map(([name, version]) => `${JSON.stringify(name)} = ${JSON.stringify(version)}`);
  return ['[tools]', ...lines, ''].join('\n');
}

export function parseToolsEnv(stdout: string, imagePath: string): Record<string, string> {
  const last = stdout.trim().split('\n').at(-1) ?? '';
  let parsed: { path?: unknown; env?: unknown };
  try {
    parsed = JSON.parse(last);
  } catch {
    throw new Error(`The installer gave no tool environment: ${last.slice(0, 500)}`);
  }
  const env: Record<string, string> = {};
  const values = parsed.env && typeof parsed.env === 'object' ? Object.entries(parsed.env) : [];
  for (const [key, value] of values) {
    if (typeof value === 'string' && /^[A-Z_][A-Z0-9_]*$/.test(key) && !key.startsWith('MISE_')) env[key] = value;
  }
  const toolPath = typeof parsed.path === 'string' ? parsed.path : '';
  env.PATH = [toolPath, imagePath].filter(Boolean).join(':');
  return env;
}

export interface InstalledTools {
  volume: string;
  env: Record<string, string>;
}

export async function installTools(
  cli: DockerCli,
  pull: PullPolicy,
  name: string,
  labels: string[],
  image: string,
  spec: ToolsSpec,
  emit: Emit,
  signal?: AbortSignal,
  imagePull: PullPolicy = pull,
): Promise<InstalledTools> {
  if (!spec.lock) throw new Error('Cannot install the tools: the run has no lock for them.');
  const names = Object.keys(spec.tools);
  emit('runner', {
    type: 'log',
    level: 'info',
    text: `Installing the tools with ${spec.image}: ${names.map((t) => `${t}@${spec.tools[t]}`).join(', ')}.`,
  });
  const started = Date.now();
  const imagePath = await cli.must(['run', '--rm', `--pull=${imagePull}`, '--entrypoint', 'printenv', image, 'PATH'], {
    signal,
    timeout: false,
  });
  if (signal?.aborted) throw new AbortError();
  const volume = `${name}-tools`;
  await cli.must(['volume', 'create', ...labels, volume], { signal });
  if (signal?.aborted) throw new AbortError();
  const r = await cli.call(
    [
      'run',
      '--rm',
      `--pull=${pull}`,
      '--name',
      volume,
      ...labels,
      '--user',
      'root',
      '--workdir',
      '/',
      '--volume',
      `${spec.volume}:${TOOLS_DIR}`,
      '--volume',
      `${volume}:${TOOLS_OUT}`,
      '--env',
      `MISE_DATA_DIR=${TOOLS_DIR}`,
      '--env',
      `MISE_CACHE_DIR=${TOOLS_DIR}/cache`,
      '--env',
      'MISE_YES=1',
      '--env',
      'MISE_LOCKED=1',
      '--env',
      `MISE_TRUSTED_CONFIG_PATHS=${TOOLS_PROJECT}`,
      '--env',
      `FACTORY_TOOLS=${toolsToml(spec.tools)}`,
      '--env',
      `FACTORY_TOOLS_LOCK=${spec.lock}`,
      '--entrypoint',
      'sh',
      spec.image,
      '-c',
      TOOLS_SCRIPT,
      'sh',
      ...names,
    ],
    { signal, timeout: false },
  );
  if (signal?.aborted) throw new AbortError();
  if (r.exitCode !== 0) {
    const mismatch = lockMismatchError(r.stderr, names, spec.lockPage);
    if (mismatch) throw mismatch;
    throw new Error(`Cannot install the tools (exit code ${r.exitCode}): ${lastLines(r.stderr, 10)}`);
  }
  const out = stdoutText(r);
  const env = parseToolsEnv(out, stdoutText(imagePath).trim());
  const platform = parseToolsPlatform(out);
  for (const l of parseLockFile(spec.lock, spec.tools)) {
    const checksum = l.platforms[platform]?.checksum;
    emit('runner', {
      type: 'log',
      level: 'info',
      text: `Installed ${l.tool} ${l.version} (${typeof checksum === 'string' ? checksum : 'no checksum'})`,
    });
  }
  emit('runner', {
    type: 'log',
    level: 'info',
    text: `Installed the tools in ${Math.round((Date.now() - started) / 1000)} s.`,
  });
  return { volume, env };
}

export async function lockTools(
  cli: DockerCli,
  pull: PullPolicy,
  image: string,
  tools: Record<string, string>,
  opts: LockToolsOptions,
): Promise<ToolLock[]> {
  const r = await cli.call(
    [
      'run',
      '--rm',
      `--pull=${pull}`,
      '--label',
      'ai-factory.lock=tools',
      '--workdir',
      '/',
      '--env',
      'MISE_YES=1',
      '--env',
      `MISE_TRUSTED_CONFIG_PATHS=${TOOLS_PROJECT}`,
      '--env',
      `FACTORY_TOOLS=${toolsToml(tools)}`,
      '--env',
      `FACTORY_LOCK_FLAGS=${opts.bump ? '--bump' : ''}`,
      '--entrypoint',
      'sh',
      image,
      '-c',
      LOCK_SCRIPT,
    ],
    { signal: opts.signal, timeout: false },
  );
  if (opts.signal?.aborted) throw new AbortError();
  if (r.exitCode !== 0) {
    throw new Error(`Cannot lock the tools (exit code ${r.exitCode}): ${lastLines(r.stderr, 10)}`);
  }
  return parseLockFile(stdoutText(r), tools);
}
