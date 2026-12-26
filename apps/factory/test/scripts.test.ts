import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { agentInputs, inputBundle } from '../src/agent/inputs';
import { loadScript, renderTemplate } from '../src/scripts';
import type { AgentInput, RepositoryInput } from '../src/agent/types';

const dir = fileURLToPath(new URL('../scripts/', import.meta.url));
const bundled = ['setup.sh', 'prepare-run.sh', 'finish.sh', 'lib.sh'];
const templates: Record<string, Record<string, string | number>> = {
  'install-tools.sh': {
    TOOLS_DIR: '/opt/mise',
    TOOLS_OUT: '/out',
    TOOLS_PROJECT: '/tmp/factory-tools',
    AGENT_UID: 1000,
  },
  'lock-tools.sh': { TOOLS_PROJECT: '/tmp/factory-tools' },
  'run-detached.sh': { RUN_DIR: '/work/run' },
  'follow-stream.sh': { RUN_DIR: '/work/run' },
  'read-stream.sh': { RUN_DIR: '/work/run' },
  'probe-run.sh': { RUN_DIR: '/work/run' },
  'install-secrets.sh': {},
  'start-agent.sh': {},
  'run-check.sh': { RUN_DIR: '/work/run' },
};
const plain = readdirSync(dir).filter((name) => name.endsWith('.sh') && !(name in templates));
const hasShellcheck = spawnSync('shellcheck', ['--version']).status === 0;

describe.skipIf(!hasShellcheck && !process.env.CI)('shellcheck of the container scripts', () => {
  it('reports no finding', () => {
    const r = spawnSync('shellcheck', ['--shell=sh', '--external-sources', ...plain], { cwd: dir, encoding: 'utf8' });
    expect(r.stdout + r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  it('reports no finding in the rendered templates', () => {
    const out = mkdtempSync(join(tmpdir(), 'factory-scripts-'));
    for (const [name, vars] of Object.entries(templates)) writeFileSync(join(out, name), loadScript(name, vars));
    const r = spawnSync('shellcheck', ['--shell=sh', ...Object.keys(templates)], { cwd: out, encoding: 'utf8' });
    expect(r.stdout + r.stderr).toBe('');
    expect(r.status).toBe(0);
  });
});

describe('the script templates', () => {
  it('puts each value in place of its placeholder', () => {
    expect(renderTemplate('t', 'cd {{DIR}} && ls {{DIR}}/{{N}}', { DIR: '/a', N: 2 })).toBe('cd /a && ls /a/2');
  });

  it('keeps the shell expansions', () => {
    expect(renderTemplate('t', `echo \${A} $B {x}`, {})).toBe(`echo \${A} $B {x}`);
  });

  it('fails for a placeholder with no value and for a value with no placeholder', () => {
    expect(() => renderTemplate('t', '{{A}}', {})).toThrow('has no value for {{A}}');
    expect(() => renderTemplate('t', 'x', { A: 1 })).toThrow('does not use A');
  });

  it('runs the detached command and writes its output and exit code', () => {
    const run = mkdtempSync(join(tmpdir(), 'factory-run-'));
    const script = loadScript('run-detached.sh', { RUN_DIR: run });
    const r = spawnSync('sh', [
      '-c',
      script,
      'sh',
      'sh',
      '-c',
      `printf '%s\\n' "$1"; echo err >&2; exit 3`,
      'x',
      `a b'c`,
    ]);
    expect(r.status).toBe(0);
    expect(readFileSync(join(run, 'stream.jsonl'), 'utf8')).toBe(`a b'c\n`);
    expect(readFileSync(join(run, 'stderr.log'), 'utf8')).toBe('err\n');
    expect(readFileSync(join(run, 'exit'), 'utf8').trim()).toBe('3');
    expect(readFileSync(join(run, 'pid'), 'utf8').trim()).toMatch(/^\d+$/);
  });

  it('reads the stream from a line and exits with 0 when there is no stream', () => {
    const run = mkdtempSync(join(tmpdir(), 'factory-run-'));
    const script = loadScript('read-stream.sh', { RUN_DIR: run });
    expect(spawnSync('sh', ['-c', script, 'sh', '2'], { encoding: 'utf8' }).status).toBe(0);
    writeFileSync(join(run, 'stream.jsonl'), 'a\nb\nc\n');
    expect(spawnSync('sh', ['-c', script, 'sh', '2'], { encoding: 'utf8' }).stdout).toBe('b\nc\n');
  });
});

describe('the container scripts in the input bundle', () => {
  const text = (name: string): string => readFileSync(`${dir}${name}`, 'utf8');
  const repo = { bundle: new Uint8Array(), with: [] } as unknown as RepositoryInput;
  const input = (prepare: boolean): AgentInput =>
    ({
      issue: { title: 't', url: 'u', body: 'b', comments: [] },
      spec: null,
      checkpoint: null,
      findings: [],
      comments: [],
      problem: null,
      specBase: null,
      instruction: null,
      check: null,
      prepare: prepare ? { script: '#!/bin/sh\n' } : null,
    }) as unknown as AgentInput;
  const dec = new TextDecoder();

  it('has the same bytes as the files', () => {
    const b = inputBundle(input(true), repo);
    for (const name of bundled) expect(dec.decode(b[`in/${name}`])).toBe(text(name));
  });

  it('has prepare-run.sh only with a prepare script', () => {
    expect(inputBundle(input(false), repo)['in/prepare-run.sh']).toBeUndefined();
  });

  it('has the commit message files only when the task has a pattern', () => {
    const none = inputBundle(input(false), repo);
    expect(none['in/commit-message.json']).toBeUndefined();
    expect(none['in/hooks/commit-msg']).toBeUndefined();
    const withPattern = { ...repo, commitMessage: { pattern: '^(A)', flags: 'i', prefix: 'A' } };
    const b = inputBundle(input(false), withPattern);
    expect(JSON.parse(dec.decode(b['in/commit-message.json']))).toEqual({ pattern: '^(A)', flags: 'i', prefix: 'A' });
    expect(dec.decode(b['in/hooks/commit-msg'])).toBe(text('commit-msg'));
    expect(agentInputs(b)).not.toContain('commit-message.json');
    expect(agentInputs(b)).not.toContain('hooks/commit-msg');
  });

  it('does not show the scripts to the agent', () => {
    const names = agentInputs(inputBundle(input(true), repo));
    for (const name of bundled) expect(names).not.toContain(name);
  });
});

const hasProcessTools = ['setsid', 'ps', 'pkill'].every((tool) => spawnSync(tool, ['--version']).status === 0);

describe.skipIf(!hasProcessTools && !process.env.CI)('run-check.sh', () => {
  const alive = (sid: string): string[] =>
    spawnSync('ps', ['-o', 'stat=,pid=', '-s', sid], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter((line) => line.trim() && !line.trim().startsWith('Z'));

  it('stops all processes of the previous check before it starts the check again', async () => {
    const root = mkdtempSync(join(tmpdir(), 'run-check-'));
    for (const path of ['work/repo', 'work/check']) mkdirSync(join(root, path), { recursive: true });
    const script = loadScript('run-check.sh', { RUN_DIR: '/work/run' }).replaceAll('/work/', `${root}/work/`);
    const check = (body: string) =>
      writeFileSync(join(root, 'work/check/check.sh'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const sidFile = join(root, 'work/run/check.sid');
    const ready = join(root, 'ready');
    check(`trap '' TERM\ntimeout 60 sh -c 'echo > "${ready}"; sleep 60'`);
    const first = spawn('sh', ['-c', script], { stdio: 'ignore', detached: true });
    let sid = '';
    try {
      await vi.waitFor(() => expect(existsSync(ready)).toBe(true), 5000);
      sid = readFileSync(sidFile, 'utf8').trim();
      expect(alive(sid).length).toBeGreaterThan(1);

      check(`ps -o stat=,pid= -s ${sid} | grep -v '^ *Z'\nexit 3`);
      const second = spawnSync('sh', ['-c', script], { encoding: 'utf8', timeout: 20_000 });
      expect(second.stderr).toBe('');
      expect(second.stdout).toBe('');
      expect(second.status).toBe(3);
      expect(readFileSync(sidFile, 'utf8').trim()).not.toBe(sid);
    } finally {
      if (sid) spawnSync('pkill', ['-KILL', '-s', sid]);
      first.kill('SIGKILL');
    }
  }, 30_000);
});

describe('finish.sh', () => {
  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (cwd: string, file: string, message: string): string => {
    writeFileSync(join(cwd, file), file);
    git(cwd, 'add', file);
    git(cwd, 'commit', '-q', '-m', message);
    return git(cwd, 'rev-parse', 'HEAD');
  };

  const checkout = () => {
    const root = mkdtempSync(join(tmpdir(), 'finish-'));
    const repo = join(root, 'work/repo');
    mkdirSync(join(root, 'work/in'), { recursive: true });
    mkdirSync(join(root, 'work/out'));
    mkdirSync(repo, { recursive: true });
    for (const name of ['finish.sh', 'lib.sh']) {
      const path = name === 'lib.sh' ? join(root, 'work/in/lib.sh') : join(root, name);
      writeFileSync(path, readFileSync(`${dir}${name}`, 'utf8').replaceAll('/work/', `${root}/work/`));
    }
    git(repo, 'init', '-q');
    git(repo, 'config', 'user.name', 'a');
    git(repo, 'config', 'user.email', 'a@example.com');
    const start = commit(repo, 'a', 'base');
    git(repo, 'checkout', '-q', '-b', 'up');
    const base = commit(repo, 'm', 'Squash merge of a PR\n\nCo-authored-by: P <p@example.com>');
    git(repo, 'update-ref', 'refs/remotes/origin/main', base);
    git(repo, 'checkout', '-q', '-b', 'factory/1', start);
    commit(repo, 'c', 'Agent change\n\nCo-authored-by: Agent <agent@example.com>');
    git(repo, 'merge', '-q', '--no-edit', 'origin/main');

    const finish = () =>
      spawnSync('sh', [join(root, 'finish.sh')], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, FACTORY_BRANCH: 'factory/1', FACTORY_BASE: 'main', FACTORY_START: start },
      });
    return { root, repo, start, base, finish };
  };

  it('makes no commit and keeps the bundle when it runs again after it completed', () => {
    const { root, repo, finish } = checkout();
    expect(finish().status).toBe(0);
    const tip = git(repo, 'rev-parse', 'factory/1');
    const bundle = readFileSync(join(root, 'work/out/branch.bundle'));
    writeFileSync(join(repo, 'from-the-check'), 'x');
    expect(finish().status).toBe(0);
    expect(git(repo, 'rev-parse', 'factory/1')).toBe(tip);
    expect(readFileSync(join(root, 'work/out/branch.bundle')).equals(bundle)).toBe(true);
  });

  it('does the full work when an earlier run did not complete', () => {
    const { repo, finish } = checkout();
    git(repo, 'branch', '-m', 'factory/1', 'elsewhere');
    expect(finish().status).not.toBe(0);
    git(repo, 'branch', '-m', 'elsewhere', 'factory/1');
    writeFileSync(join(repo, 'left'), 'x');
    expect(finish().status).toBe(0);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('removes co-author lines from the agent commits but keeps the merged base commits', () => {
    const { repo, start, base, finish } = checkout();
    const r = finish();
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(spawnSync('git', ['merge-base', '--is-ancestor', base, 'factory/1'], { cwd: repo }).status).toBe(0);
    expect(git(repo, 'log', '--format=%B', `${start}..factory/1`, '^origin/main')).not.toMatch(/co-authored-by/i);
  });
});
