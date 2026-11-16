import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Redactor } from '../src/events/log';
import { grantedSecrets, resolveStepSecrets, SecretError, secretValues } from '../src/secrets';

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
      env: { API_TOKEN: 'api-token' },
      docker: false,
    },
  },
};
const repo = { repo: 'org/tools', environment: 'akamai-tools' };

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
