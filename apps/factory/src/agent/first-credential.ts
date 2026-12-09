export function firstCredential(
  credentialEnv: readonly string[],
  env: NodeJS.ProcessEnv,
  label: string,
): [name: string, value: string] {
  for (const name of credentialEnv) {
    const v = env[name];
    if (v) return [name, v];
  }
  throw new Error(`Set one of these environment variables for ${label}: ${credentialEnv.join(', ')}.`);
}

export function setCredentials(
  credentialEnv: readonly string[],
  env: NodeJS.ProcessEnv,
  label: string,
): Record<string, string> {
  const set = credentialEnv.flatMap((name): [string, string][] => (env[name] ? [[name, env[name]]] : []));
  if (set.length === 0) {
    throw new Error(`Set one of these environment variables for ${label}: ${credentialEnv.join(', ')}.`);
  }
  return Object.fromEntries(set);
}
