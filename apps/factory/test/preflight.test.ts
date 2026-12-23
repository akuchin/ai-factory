import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type PreflightDeps, preflight } from '../src/startup/preflight';

const yaml = `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
agent: simulated
repositories:
  - repo: org/one
    tokenEnv: ONE_TOKEN
`;

function configEnv(text: string): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'factory-preflight-'));
  const path = join(dir, 'factory.yaml');
  writeFileSync(path, text);
  return { FACTORY_CONFIG: path, FACTORY_DATABASE_URL: 'postgres://x' };
}

const up: PreflightDeps = {
  postgres: async () => {},
  temporal: async () => {},
  migrations: async () => ({ pending: [], unknown: [] }),
};

describe('preflight', () => {
  it('passes when the configuration loads and both services answer', async () => {
    const result = await preflight({ ...configEnv(yaml), ONE_TOKEN: 't' }, up);
    expect(result.ok).toBe(true);
    expect(result.lines).toEqual([
      'Configuration: OK (1 repositories).',
      'PostgreSQL: OK.',
      'Temporal: OK.',
      'Migrations: OK (nothing to apply).',
    ]);
  });

  it('fails on a configuration error and does not connect to the services', async () => {
    let connected = false;
    const spy = async () => {
      connected = true;
    };
    const result = await preflight(configEnv('repositories: 5\n'), { ...up, postgres: spy, temporal: spy });
    expect(result.ok).toBe(false);
    expect(result.lines[0]).toMatch(/^Configuration: /);
    expect(connected).toBe(false);
  });

  it('fails when a service does not answer, and only warns about a missing token', async () => {
    const result = await preflight(configEnv(yaml), {
      ...up,
      temporal: async () => {
        throw new Error('connection refused');
      },
    });
    expect(result.ok).toBe(false);
    expect(result.lines).toContain('Warning: ONE_TOKEN is not set. org/one cannot be polled.');
    expect(result.lines).toContain('Temporal: connection refused');
  });

  it('fails when a local runner has no Docker socket', async () => {
    const text = `${yaml}runners:\n  - name: box\n    type: docker\n    host: local\n    labels: [x]\n`;
    const env = { ...configEnv(text), ONE_TOKEN: 't', DOCKER_HOST: 'unix:///nonexistent/docker.sock' };
    const result = await preflight(env, up);
    expect(result.ok).toBe(false);
    expect(result.lines.some((l) => l.startsWith('Docker: Runner box'))).toBe(true);
  });

  it('shows the migrations that the start applies', async () => {
    const result = await preflight(
      { ...configEnv(yaml), ONE_TOKEN: 't' },
      { ...up, migrations: async () => ({ pending: ['0040_a', '0041_b'], unknown: [] }) },
    );
    expect(result.ok).toBe(true);
    expect(result.lines).toContain('Migrations: OK (the start applies 0040_a, 0041_b).');
  });

  it('fails when the database has a migration that the image does not have', async () => {
    const result = await preflight(configEnv(yaml), {
      ...up,
      migrations: async () => ({ pending: [], unknown: ['0040_new'] }),
    });
    expect(result.ok).toBe(false);
    expect(result.lines).toContain('Migrations: the database has migrations that are not in this image: 0040_new.');
  });

  it('does not read the migrations when PostgreSQL fails', async () => {
    let called = false;
    const result = await preflight(configEnv(yaml), {
      ...up,
      postgres: async () => {
        throw new Error('down');
      },
      migrations: async () => {
        called = true;
        return { pending: [], unknown: [] };
      },
    });
    expect(result.ok).toBe(false);
    expect(called).toBe(false);
  });

  it('fails when the migrations cannot be read', async () => {
    const result = await preflight(configEnv(yaml), {
      ...up,
      migrations: async () => {
        throw new Error('boom');
      },
    });
    expect(result.ok).toBe(false);
    expect(result.lines).toContain('Migrations: boom');
  });
});
