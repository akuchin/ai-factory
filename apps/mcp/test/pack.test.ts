import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const pkg = join(import.meta.dirname, '..');
const dirs: string[] = [];
const temp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('package', () => {
  it('packs, installs in an empty folder, and prints the usage', () => {
    const out = temp('mcp-pack-');
    execFileSync('pnpm', ['pack', '--pack-destination', out], { cwd: pkg, stdio: 'pipe' });
    const tarball = readdirSync(out).find((f) => f.endsWith('.tgz'));
    expect(tarball).toBeDefined();
    const dest = temp('mcp-install-');
    writeFileSync(join(dest, 'package.json'), '{"name":"probe","private":true}');
    execFileSync('npm', ['install', '--no-audit', '--no-fund', join(out, tarball as string)], {
      cwd: dest,
      stdio: 'pipe',
    });
    const bin = join(dest, 'node_modules', '.bin', 'ai-factory-mcp');
    const help = execFileSync(bin, ['--help'], { cwd: dest, encoding: 'utf8' });
    expect(help).toContain('Usage: ai-factory-mcp');
    expect(help).toContain('FACTORY_URL');
    const main = readFileSync(join(dest, 'node_modules', '@kuca.dev', 'ai-factory-mcp', 'dist', 'main.js'), 'utf8');
    expect(main.startsWith('#!/usr/bin/env node')).toBe(true);
    expect(main).not.toContain('@ai-factory/shared');
  }, 180_000);

  it('has the publication fields and only the two runtime dependencies', () => {
    const json = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
    expect(Object.keys(json.dependencies).sort()).toEqual(['@modelcontextprotocol/sdk', 'zod']);
    expect(json.private).toBeUndefined();
    expect(json.publishConfig).toEqual({ access: 'public', provenance: true });
    expect(json.bin).toEqual({ 'ai-factory-mcp': 'dist/main.js' });
  });
});
