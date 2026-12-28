import { dockerRunner } from './runners';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DockerRunner } from '../../src/runner/docker';

const ARG_END = '\x1f';
const CALL_END = '\x1e';

const RECORD_CALL = `#!/bin/sh
d="$(dirname "$0")"
printf '%s\\037' "$@" >> "$d/calls"
printf '\\036' >> "$d/calls"
if [ "$1" = build ]; then env > "$d/build.env"; cat > "$d/build.stdin"; fi
echo $$ > "$d/pid.new" && mv "$d/pid.new" "$d/pid"
`;

function install(script: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'fake-docker-'));
  writeFileSync(join(dir, 'docker'), script);
  chmodSync(join(dir, 'docker'), 0o755);
  return dir;
}

const envIn = (dir: string): NodeJS.ProcessEnv => ({ ...process.env, PATH: `${dir}:${process.env.PATH}` });

function runnerIn(dir: string, commandSeconds: number): DockerRunner {
  return dockerRunner({ env: envIn(dir), commandSeconds });
}

export function flagValues(args: string[], flag: string): string[] {
  return args.flatMap((a, i) => (a === flag ? [args[i + 1] ?? ''] : []));
}

export interface ScriptedDocker {
  env: NodeJS.ProcessEnv;
  runner: DockerRunner;
  calls(): string[][];
  has(...parts: string[]): boolean;
  find(...parts: string[]): string[];
  exists(file: string): boolean;
  read(file: string): string;
  write(file: string, text: string): void;
  alive(): boolean;
}

export function scriptedDocker(
  body: string,
  o: { files?: Record<string, string>; commandSeconds?: number } = {},
): ScriptedDocker {
  const dir = install(`${RECORD_CALL}${body}\n`);
  for (const [name, text] of Object.entries(o.files ?? {})) writeFileSync(join(dir, name), text);
  const exists = (file: string) => existsSync(join(dir, file));
  const calls = () =>
    exists('calls')
      ? readFileSync(join(dir, 'calls'), 'utf8')
          .split(CALL_END)
          .filter(Boolean)
          .map((c) => c.split(ARG_END).slice(0, -1))
      : [];
  const match = (parts: string[]) => calls().find((args) => parts.every((p) => args.includes(p)));
  return {
    env: envIn(dir),
    runner: runnerIn(dir, o.commandSeconds ?? 300),
    calls,
    has: (...parts) => match(parts) !== undefined,
    find: (...parts) => {
      const found = match(parts);
      if (!found) throw new Error(`No docker call has ${parts.join(' ')}. Calls: ${JSON.stringify(calls())}`);
      return found;
    },
    exists,
    read: (file) => readFileSync(join(dir, file), 'utf8'),
    write: (file, text) => writeFileSync(join(dir, file), text),
    alive: () => {
      const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
  };
}

interface FakeContainer {
  run: string;
  networks?: string[];
  volumes?: string[];
}

export interface DockerObjects {
  containers?: Record<string, FakeContainer>;
  networks?: Record<string, { run: string }>;
  volumes?: Record<string, { run: string }>;
}

const STATEFUL_DOCKER = `#!${process.execPath}
const { existsSync, readdirSync, readFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
const fail = (text) => { process.stderr.write(text + '\\n'); process.exit(1); };
const all = (kind) => readdirSync(join(__dirname, kind)).map((id) =>
  ({ id, ...JSON.parse(readFileSync(join(__dirname, kind, id), 'utf8')) }));
const value = (flag) => args[args.indexOf(flag) + 1];
const list = (kind) => {
  const run = value('--filter').split('label=ai-factory.run=')[1];
  const format = args.includes('--quiet') ? '{{.ID}}' : value('--format');
  for (const o of all(kind).filter((x) => x.run === run))
    console.log(format.replace('{{.ID}}', o.id).replace('{{.Networks}}', (o.networks ?? ['bridge']).join(',')));
};
const remove = (kind, names, users) => {
  for (const name of names) {
    const path = join(__dirname, kind, name);
    if (!existsSync(path)) fail('Error: No such object: ' + name);
    if (all('containers').some((c) => (c[users] ?? []).includes(name))) fail('Error: ' + name + ' is in use');
    rmSync(path);
  }
};
const [command, action] = args;
if (command === 'ps') list('containers');
else if (command === 'rm') {
  const error = join(__dirname, 'rm.err');
  if (existsSync(error)) fail(readFileSync(error, 'utf8'));
  remove('containers', args.slice(1).filter((a) => !a.startsWith('-')), 'none');
}
else if (action === 'ls') list(command + 's');
else if (action === 'rm') remove(command + 's', args.slice(2), command + 's');
else fail('The fake docker does not know: ' + args.join(' '));
`;

export function statefulDocker(objects: DockerObjects, rmError?: string) {
  const dir = install(STATEFUL_DOCKER);
  const kinds = ['containers', 'networks', 'volumes'] as const;
  for (const kind of kinds) {
    mkdirSync(join(dir, kind));
    for (const [name, o] of Object.entries(objects[kind] ?? {}))
      writeFileSync(join(dir, kind, name), JSON.stringify(o));
  }
  if (rmError) writeFileSync(join(dir, 'rm.err'), rmError);
  return {
    runner: runnerIn(dir, 300),
    left: () => kinds.flatMap((kind) => readdirSync(join(dir, kind))).sort(),
  };
}
