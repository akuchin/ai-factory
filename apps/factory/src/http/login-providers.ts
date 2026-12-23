import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createLocalJWKSet } from 'jose';
import * as oidc from 'openid-client';
import { type Config, configFilePath } from '../config';
import { errorMessage } from '../util';

type Providers = Config['authProviders'];
export type Provider = Providers[number];
export type Target =
  | { flow: 'code'; provider: Provider; client: oidc.Configuration }
  | { flow: 'id-token'; provider: Provider & { flow: 'id-token' }; jwks: ReturnType<typeof createLocalJWKSet> };
export type Targets = Map<string, Target>;

function readJwks(provider: Provider & { flow: 'id-token' }): ReturnType<typeof createLocalJWKSet> {
  const path = resolve(dirname(configFilePath(process.env)), provider.jwksFile);
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const keys = (parsed as { keys?: unknown } | null)?.keys;
    if (!Array.isArray(keys)) throw new Error('the file has no "keys" array');
    const signing = keys.filter((k: { use?: string } | null) => k?.use !== 'enc');
    if (signing.length === 0) throw new Error('the file has no key for a signature');
    return createLocalJWKSet({ keys: signing });
  } catch (err) {
    throw new Error(`Cannot read the JWKS file of the provider "${provider.id}" (${path}): ${errorMessage(err)}`);
  }
}

async function discover(p: Provider & { flow: 'code' }): Promise<oidc.Configuration> {
  try {
    const issuer = new URL(p.issuer);
    return await oidc.discovery(
      issuer,
      p.clientId,
      process.env[p.clientSecretEnv],
      undefined,
      issuer.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined,
    );
  } catch (err) {
    throw new Error(`Cannot read the OIDC configuration of the provider "${p.id}" (${p.issuer}): ${errorMessage(err)}`);
  }
}

export async function prepareProviders(providers: Providers): Promise<Targets> {
  const targets: Targets = new Map();
  for (const p of providers) {
    targets.set(
      p.id,
      p.flow === 'code'
        ? { flow: 'code', provider: p, client: await discover(p) }
        : { flow: 'id-token', provider: p, jwks: readJwks(p) },
    );
  }
  return targets;
}
