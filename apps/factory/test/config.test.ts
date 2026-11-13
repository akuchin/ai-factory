import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';

function load(yaml: string) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-config-'));
  const path = join(dir, 'factory.yaml');
  writeFileSync(path, yaml);
  return loadConfig({ FACTORY_CONFIG: path, FACTORY_DATABASE_URL: 'postgres://x' });
}

const base = `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
agent: simulated
environments:
  akamai-tools:
    image: factory/agent-akamai:1
    volumes: [{ name: factory-cache-akamai, path: /cache }]
`;

describe('loadConfig', () => {
  it('keeps the Git author of a repository', () => {
    const config = load(`${base}
repositories:
  - repo: org/one
    tokenEnv: ONE_TOKEN
  - repo: org/two
    tokenEnv: TWO_TOKEN
    environment: akamai-tools
    gitAuthor: { name: Work Name, email: work@example.com }
`);
    expect(config.repositories[0]?.gitAuthor).toBeUndefined();
    expect(config.repositories[1]?.gitAuthor).toEqual({ name: 'Work Name', email: 'work@example.com' });
    expect(config.secretEnvNames).toContain('TWO_TOKEN');
  });

  it('rejects a Git author with no valid email', () => {
    expect(() =>
      load(`${base}
repositories:
  - repo: org/two
    tokenEnv: TWO_TOKEN
    gitAuthor: { name: Work Name, email: not-an-email }
`),
    ).toThrow(/not correct/);
  });

  it('reads the "with" repositories with their defaults', () => {
    const config = load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    with:
      - org/tools
      - { repo: org/sandboxes, path: sbx, tokenEnv: SBX_TOKEN }
`);
    expect(config.repositories[0]?.with).toEqual([
      { repo: 'org/tools', path: 'tools', tokenEnv: 'MAIN_TOKEN' },
      { repo: 'org/sandboxes', path: 'sbx', tokenEnv: 'SBX_TOKEN' },
    ]);
    expect(config.secretEnvNames).toEqual(expect.arrayContaining(['MAIN_TOKEN', 'SBX_TOKEN']));
  });

  it.each([
    ['the main repository', '[org/main]', /own "with" list/],
    ['a repository two times', '[org/tools, org/tools]', /two times/],
    ['two repositories in one folder', '[org/tools, { repo: other/tools }]', /use the folder "tools"/],
    ['a reserved folder', '[{ repo: org/tools, path: .github }]', /not correct/],
    ['a path with a slash', '[{ repo: org/tools, path: a/b }]', /not correct/],
    ['an unknown key', '[{ repo: org/tools, write: true }]', /not correct/],
  ])('rejects %s in "with"', (_name, list, error) => {
    expect(() =>
      load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    with: ${list}
`),
    ).toThrow(error);
  });

  it('rejects a repository that is in two places', () => {
    expect(() =>
      load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    with: [org/tools]
  - repo: org/tools
    tokenEnv: MAIN_TOKEN
`),
    ).toThrow(/org\/tools is in "with" of org\/main and also a repository/);
  });

  it('rejects an environment that does not exist', () => {
    expect(() =>
      load(`${base}
repositories:
  - repo: org/two
    tokenEnv: TWO_TOKEN
    environment: missing
`),
    ).toThrow(/environment "missing" of org\/two does not exist/);
  });
});
