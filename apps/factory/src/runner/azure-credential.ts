import { readFileSync } from 'node:fs';
import { ClientAssertionCredential, ClientSecretCredential, type TokenCredential } from '@azure/identity';
import { AZURE_FEDERATION_ENV } from '../config';
import { errorMessage } from '../util';
import { federationAssertion } from './azure-federation';

export function azureCredential(env: NodeJS.ProcessEnv, o: { user: string; extraEnv?: string[] }): TokenCredential {
  const login = env.AZURE_CLIENT_SECRET ? [] : AZURE_FEDERATION_ENV;
  const missing = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', ...(o.extraEnv ?? []), ...login].filter((n) => !env[n]);
  if (missing.length)
    throw new Error(
      `${o.user} needs these environment variables: ${missing.join(', ')}. ` +
        'For the login, set AZURE_CLIENT_SECRET or the AZURE_FEDERATION_* variables.',
    );
  const tenant = env.AZURE_TENANT_ID as string;
  const clientId = env.AZURE_CLIENT_ID as string;
  if (env.AZURE_CLIENT_SECRET) return new ClientSecretCredential(tenant, clientId, env.AZURE_CLIENT_SECRET);

  const keyFile = env.AZURE_FEDERATION_KEY_FILE as string;
  let keyPem: string;
  try {
    keyPem = readFileSync(keyFile, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read AZURE_FEDERATION_KEY_FILE ${keyFile}: ${errorMessage(err)}`);
  }
  const issuer = env.AZURE_FEDERATION_ISSUER as string;
  const subject = env.AZURE_FEDERATION_SUBJECT as string;
  return new ClientAssertionCredential(tenant, clientId, async () => federationAssertion(keyPem, issuer, subject));
}
