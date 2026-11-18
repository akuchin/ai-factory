import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { federationAssertion } from '../src/runner/azure-federation';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
const parts = (jwt: string) => jwt.split('.') as [string, string, string];

describe('federationAssertion', () => {
  const now = Date.UTC(2026, 10, 18, 12, 0, 0);
  const [header, payload, signature] = parts(federationAssertion(pem, 'https://issuer.example', 'ai-factory', now));

  it('has an RS256 signature of the public key', () => {
    expect(verify('sha256', Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url'))).toBe(
      true,
    );
  });

  it('has the kid of federation-key.sh: SHA-256 of the DER public key', () => {
    const kid = createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' }))
      .digest('base64url');
    expect(decode(header)).toEqual({ alg: 'RS256', typ: 'JWT', kid });
  });

  it('has the claims that Entra ID checks, valid for 5 minutes', () => {
    const claims = decode(payload);
    expect(claims).toMatchObject({
      iss: 'https://issuer.example',
      sub: 'ai-factory',
      aud: 'api://AzureADTokenExchange',
      iat: now / 1000,
      nbf: now / 1000,
      exp: now / 1000 + 300,
    });
    expect(claims.jti).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('has a new jti in each assertion', () => {
    const jti = (a: string) => decode(parts(a)[1]).jti;
    expect(jti(federationAssertion(pem, 'i', 's'))).not.toBe(jti(federationAssertion(pem, 'i', 's')));
  });
});
