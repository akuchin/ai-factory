import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Redactor } from '../src/events/log';
import {
  grantedSecrets,
  repoSecrets,
  resolveStepSecrets,
  secretSourceProblem,
  SecretError,
  secretValues,
} from '../src/secrets';

const dir = mkdtempSync(join(tmpdir(), 'factory-secrets-'));
const edgercPath = join(dir, '.edgerc');
const EDGERC = `[default]
client_secret = abcdefgh12345678abcdefgh
host = akab-test1234.luna.akamaiapis.net
access_token = akab-access-token-1234
client_token = akab-client-token-5678
`;
writeFileSync(edgercPath, EDGERC);

const config = {
  secrets: { 'akamai-edgerc': { file: edgercPath }, 'api-token': { env: 'API_SOURCE' }, unused: { env: 'UNUSED' } },
  environments: {
    'akamai-tools': {
      image: 'factory/agent-akamai:1',
      volumes: [],
      files: [{ secret: 'akamai-edgerc', path: '/home/agent/.edgerc' }],
      env: { API_TOKEN: { secret: 'api-token' }, PLAIN: 'value' },
      docker: false,
      tools: {},
    },
  },
};
const repo = { repo: 'org/tools', environment: 'akamai-tools' };

describe('secret sources', () => {
  const full = {
    ...config,
    mcpServers: {
      a: { command: ['x'], env: { K: `\${secret:mcp-a}`, L: `\${secret:api-token}` } },
      b: { url: 'https://x', headers: { H: `Bearer \${secret:mcp-b}` } },
      c: { url: 'https://x', headers: { H: `\${secret:mcp-c}` } },
    },
  } as never;

  it('lists the environment secrets and the MCP references of granted servers once', () => {
    expect(repoSecrets(full, { ...repo, mcp: ['a', 'b', 'gone'] })).toEqual([
      'akamai-edgerc',
      'api-token',
      'mcp-a',
      'mcp-b',
    ]);
  });

  it('finds a problem with no read of the value', () => {
    const cfg = { secrets: { ...config.secrets, 'no-file': { file: join(dir, 'missing') }, dir: { file: dir } } };
    expect(secretSourceProblem(cfg, 'api-token', { API_SOURCE: 'topsecretvalue' })).toBeNull();
    for (const env of [{}, { API_SOURCE: '' }]) {
      const text = secretSourceProblem(cfg, 'api-token', env);
      expect(text).toContain('api-token');
      expect(text).toContain('API_SOURCE');
    }
    expect(secretSourceProblem(cfg, 'akamai-edgerc')).toBeNull();
    expect(secretSourceProblem(cfg, 'no-file')).toMatch(/missing of the secret no-file: ENOENT/);
    expect(secretSourceProblem(cfg, 'dir')).toContain('not a file');
    expect(secretSourceProblem(cfg, 'nope')).toBe('The secret nope does not exist in factory.yaml.');
    expect(secretSourceProblem(cfg, 'akamai-edgerc')).toBeNull();
    expect(secretSourceProblem(cfg, 'no-file') ?? '').not.toContain('abcdefgh');
  });
});

describe('project secrets', () => {
  it('lists the grants of the environment', () => {
    expect(grantedSecrets(config, repo)).toEqual(['akamai-edgerc', 'api-token']);
    expect(grantedSecrets(config, { environment: undefined })).toEqual([]);
  });

  it('gives a step only the secrets in its list', () => {
    const all = resolveStepSecrets(
      config,
      repo,
      { name: 'code', secrets: ['akamai-edgerc', 'api-token'] },
      { API_SOURCE: 'api-value' },
    );
    expect(all.files.map((f) => [f.path, new TextDecoder().decode(f.content)])).toEqual([
      ['/home/agent/.edgerc', EDGERC],
    ]);
    expect(all.env).toEqual({ API_TOKEN: 'api-value' });

    const one = resolveStepSecrets(config, repo, { name: 'qa', secrets: ['api-token'] }, { API_SOURCE: 'api-value' });
    expect(one.files).toEqual([]);
    expect(one.env).toEqual({ API_TOKEN: 'api-value' });

    expect(resolveStepSecrets(config, repo, { name: 'review' })).toEqual({ files: [], env: {} });
  });

  it('refuses a secret that is not granted, not set, or not readable', () => {
    expect(() => resolveStepSecrets(config, repo, { name: 'code', secrets: ['unused'] })).toThrow(SecretError);
    expect(() => resolveStepSecrets(config, repo, { name: 'code', secrets: ['api-token'] }, {})).toThrow(
      /API_SOURCE .* not set/,
    );
    const broken = { ...config, secrets: { ...config.secrets, 'akamai-edgerc': { file: join(dir, 'none') } } };
    expect(() => resolveStepSecrets(broken, repo, { name: 'code', secrets: ['akamai-edgerc'] })).toThrow(
      /Cannot read the file .* ENOENT/,
    );
  });

  it('hides each value of an .edgerc file in the log', () => {
    const values = secretValues(EDGERC);
    expect(values).toContain('abcdefgh12345678abcdefgh');
    expect(values).toContain('akab-access-token-1234');
    expect(values).not.toContain('[default]');
    const redactor = new Redactor([]);
    redactor.add(values);
    redactor.add(['short']);
    expect(redactor.redact('secret abcdefgh12345678abcdefgh, token akab-client-token-5678, short')).toBe(
      'secret ***, token ***, short',
    );
  });
});
