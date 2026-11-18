#!/bin/sh
# Makes the RS256 key that the factory signs its Azure login with, and the public JWKS for the OIDC issuer.
set -eu
dir="${1:-$HOME/.ai-factory/azure}"
key="$dir/federation.key"
jwks="$dir/federation-jwks.json"

mkdir -p "$dir"
chmod 700 "$dir"
if [ -e "$key" ]; then
  echo "$key exists. Remove it to make a new key." >&2
  exit 1
fi
(umask 077 && openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$key")

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
n=$(openssl rsa -in "$key" -noout -modulus | cut -d= -f2 | xxd -r -p | b64url)
# The kid is the same value that the factory puts in the JWT header.
kid=$(openssl rsa -in "$key" -pubout -outform DER 2>/dev/null | openssl dgst -sha256 -binary | b64url)
printf '{"keys":[{"kty":"RSA","use":"sig","alg":"RS256","kid":"%s","n":"%s","e":"AQAB"}]}\n' "$kid" "$n" > "$jwks"
echo "Private key: $key"
echo "JWKS:        $jwks"
