export interface CredentialPair {
  env: string;
  as: string;
}

export type CredentialItem = string | CredentialPair;

export function credentialPairs(items: readonly CredentialItem[], defaultAs?: string): CredentialPair[] {
  return items.map((i) => (typeof i === 'string' ? { env: i, as: defaultAs ?? i } : i));
}

function missing(items: readonly CredentialPair[], label: string): Error {
  return new Error(`Set one of these environment variables for ${label}: ${items.map((i) => i.env).join(', ')}.`);
}

export function firstCredential(
  items: readonly CredentialItem[],
  env: NodeJS.ProcessEnv,
  label: string,
  defaultAs?: string,
): [name: string, value: string] {
  const all = credentialPairs(items, defaultAs);
  for (const p of all) {
    const v = env[p.env];
    if (v) return [p.as, v];
  }
  throw missing(all, label);
}

export function setCredentials(
  items: readonly CredentialItem[],
  env: NodeJS.ProcessEnv,
  label: string,
  defaultAs?: string,
): Record<string, string> {
  const all = credentialPairs(items, defaultAs);
  const set = all.flatMap((p): [string, string][] => (env[p.env] ? [[p.as, env[p.env] as string]] : []));
  if (set.length === 0) throw missing(all, label);
  return Object.fromEntries(set);
}
