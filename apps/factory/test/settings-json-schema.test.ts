import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { FileSchema } from '../src/config';
import { settingsJsonSchema } from '../src/settings/json-schema';

const MINIMAL = `
publicUrl: http://localhost:8080
gitAuthor:
  name: Your Name
  email: you@example.com
agent: claude-code
github:
  write: true
  apps:
    personal: { appIdEnv: FACTORY_APP_ID, privateKeyEnv: FACTORY_APP_KEY }
repositories:
  - repo: your-name/your-repo
    app: personal
    runsOn: [local-docker]
runners:
  - { name: local-docker, type: docker, slots: 1 }
`;
const FULL = `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
authProviders:
  - { id: kc, name: KC, issuer: 'http://idp.test', clientId: x, clientSecretEnv: KC_SECRET, rolesClaims: [roles] }
  - { id: vpn, name: VPN, issuer: 'http://vpn.test', clientId: x, flow: id-token, authorizationEndpoint: 'http://vpn.test/auth', jwksFile: k.json, rolesClaims: [[a, roles]] }
runners:
  - { name: sim-1, type: simulated, host: local, slots: 1 }
  - { name: az, type: docker, power: { provider: azure-vm, resourceGroup: g, vm: v } }
  - { name: aws, type: docker, power: { provider: aws-ec2, region: eu-central-1, instanceId: i-0abc } }
repositories:
  - { repo: org/one, tokenEnv: ONE_TOKEN, label: factory, authors: any, access: { viewers: a, approvers: [b] } }
`;

const { file, repository } = settingsJsonSchema();
const ajv = addFormats(new Ajv2020({ allErrors: true, strict: false }) as never) as unknown as Ajv2020;
const validateFile = ajv.compile(file);
const validateRepo = ajv.compile(repository);
const check = (v: typeof validateFile, text: string) => {
  const ok = v(parse(text));
  return { ok, errors: v.errors ?? [] };
};
const withRepo = (item: string) => MINIMAL.replace('repositories:\n', `repositories:\n  - ${item}\n`);

describe('settings JSON schema', () => {
  it('describes each top-level key and each repository key', () => {
    const top = Object.keys(FileSchema.shape);
    const props = file.properties as Record<string, { description?: string }>;
    for (const key of top) expect(props[key]?.description, key).toBeTruthy();
    const items = repository.properties as Record<string, { description?: string }>;
    for (const key of Object.keys(items)) expect(items[key]?.description, key).toBeTruthy();
    expect(Object.keys(items)).toContain('runsOn');
  });

  it('layers the mail server with its defaults', () => {
    type Node = { required?: string[]; properties?: Record<string, Node & { default?: unknown }> };
    const root = file.properties as Record<string, Node>;
    const smtp = root.notifications!.properties!.email!.properties!.smtp!;
    expect(smtp.required).toEqual(['host']);
    expect(smtp.properties!.port).toBeDefined();
    const fromDefaults = root.defaults!.properties!.smtp!;
    expect(fromDefaults).toBeDefined();
    expect(fromDefaults.required).toBeUndefined();
    const text = `${MINIMAL}notifications:\n  email:\n    from: f@example.com\n    smtp: { host: smtp.test }\ndefaults:\n  smtp: { port: 25 }\n`;
    expect(check(validateFile, text).errors).toEqual([]);
  });

  it('accepts valid files', () => {
    expect(check(validateFile, MINIMAL).errors).toEqual([]);
    expect(check(validateFile, FULL).errors).toEqual([]);
  });

  it('rejects wrong repository items', () => {
    const unknown = check(validateFile, withRepo('{ repo: a/b, wrong: 1 }'));
    expect(unknown.errors.map((e) => [e.keyword, e.instancePath])).toContainEqual([
      'additionalProperties',
      '/repositories/0',
    ]);
    const authors = check(validateFile, withRepo('{ repo: a/b, authors: nobody }'));
    expect(authors.errors.map((e) => [e.keyword, e.instancePath])).toContainEqual(['enum', '/repositories/0/authors']);
    const none = check(validateFile, withRepo('{ label: x }'));
    expect(none.errors.map((e) => [e.keyword, e.instancePath])).toContainEqual(['required', '/repositories/0']);
  });

  it('requires a key with the default null', () => {
    const text = MINIMAL.replace('publicUrl: http://localhost:8080\n', '');
    expect(check(validateFile, text).errors.map((e) => e.keyword)).toContain('required');
  });

  it('accepts a partial pipelineLimits', () => {
    expect(check(validateFile, `${MINIMAL}pipelineLimits: { maxFixRounds: 5 }\n`).errors).toEqual([]);
  });

  it('gives the schema of one repository item', () => {
    expect(check(validateRepo, '{ repo: a/b }').errors).toEqual([]);
    expect(check(validateRepo, '{ repo: a/b, wrong: 1 }').ok).toBe(false);
    expect(check(validateRepo, '{}').ok).toBe(false);
  });

  it('gives the schema of the item defaults with no required', () => {
    expect(
      check(validateFile, `${MINIMAL}defaults:\n  repository: { label: x }\n  runner: { slots: 2 }\n`).errors,
    ).toEqual([]);
    expect(check(validateFile, `${MINIMAL}defaults:\n  repository: { wrong: x }\n`).ok).toBe(false);
  });
});
