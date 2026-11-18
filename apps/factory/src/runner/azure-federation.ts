import { createHash, createPrivateKey, createPublicKey, type KeyObject, randomUUID, sign } from 'node:crypto';

// Entra ID accepts only this audience in a federated assertion.
const AUDIENCE = 'api://AzureADTokenExchange';
const LIFETIME_SECONDS = 300;

// The kid must match the JWKS of the issuer: infra/terraform/azure-runners/federation-key.sh
// makes it as the SHA-256 of the DER public key, in base64url.
export function keyId(key: KeyObject): string {
  return createHash('sha256')
    .update(createPublicKey(key).export({ type: 'spki', format: 'der' }))
    .digest('base64url');
}

export function federationAssertion(keyPem: string, issuer: string, subject: string, now: number = Date.now()): string {
  const key = createPrivateKey(keyPem);
  const iat = Math.floor(now / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${part({ alg: 'RS256', typ: 'JWT', kid: keyId(key) })}.${part({
    iss: issuer,
    sub: subject,
    aud: AUDIENCE,
    iat,
    nbf: iat,
    exp: iat + LIFETIME_SECONDS,
    jti: randomUUID(),
  })}`;
  return `${input}.${sign('sha256', Buffer.from(input), key).toString('base64url')}`;
}
