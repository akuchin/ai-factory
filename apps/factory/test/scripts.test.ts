import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { agentInputs, inputBundle } from '../src/agent/container-agent';
import type { AgentInput, RepositoryInput } from '../src/agent/types';

/**
 * The shellcheck test skips when shellcheck is not on the PATH (for example on a laptop).
 * The image factory/agent-node:1 has shellcheck, so the check of the factory runs it.
 */
const dir = fileURLToPath(new URL('../scripts/', import.meta.url));
const files = ['setup.sh', 'prepare-run.sh', 'finish.sh', 'lib.sh'];
const hasShellcheck = spawnSync('shellcheck', ['--version']).status === 0;

describe.skipIf(!hasShellcheck)('shellcheck of the container scripts', () => {
  it('reports no finding', () => {
    const r = spawnSync('shellcheck', ['--shell=sh', '--external-sources', ...files], { cwd: dir, encoding: 'utf8' });
    expect(r.stdout + r.stderr).toBe('');
    expect(r.status).toBe(0);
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
    for (const name of files) expect(dec.decode(b[`in/${name}`])).toBe(text(name));
  });

  it('has prepare-run.sh only with a prepare script', () => {
    expect(inputBundle(input(false), repo)['in/prepare-run.sh']).toBeUndefined();
  });

  it('has the loop over with.tsv in lib.sh only', () => {
    for (const name of files) expect(/while .*read/.test(text(name))).toBe(name === 'lib.sh');
  });

  it('does not show the scripts to the agent', () => {
    const names = agentInputs(inputBundle(input(true), repo));
    for (const name of files) expect(names).not.toContain(name);
  });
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

  // GitHub puts "Co-authored-by" in a squash merge. A rewrite of such a commit of the base branch
  // gives a copy with a new SHA, and the PR then still conflicts with the base branch.
  it('removes co-author lines from the agent commits but keeps the merged base commits', () => {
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

    const r = spawnSync('sh', [join(root, 'finish.sh')], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, FACTORY_BRANCH: 'factory/1', FACTORY_BASE: 'main', FACTORY_START: start },
    });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(spawnSync('git', ['merge-base', '--is-ancestor', base, 'factory/1'], { cwd: repo }).status).toBe(0);
    expect(git(repo, 'log', '--format=%B', `${start}..factory/1`, '^origin/main')).not.toMatch(/co-authored-by/i);
  });
});
