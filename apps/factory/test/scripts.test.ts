import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { agentInputs, inputBundle } from '../src/agent/container-agent';
import type { AgentInput, RepositoryInput } from '../src/agent/types';

/**
 * The shell scripts of the container are files in apps/factory/scripts/.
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
