import { createHash, createPrivateKey, createPublicKey, type KeyObject, randomUUID, sign } from 'node:crypto';

const AUDIENCE = 'api://AzureADTokenExchange';
const LIFETIME_SECONDS = 300;

function keyId(key: KeyObject): string {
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
