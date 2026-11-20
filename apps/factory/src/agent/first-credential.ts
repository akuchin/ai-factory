/** It is not in credentials.ts: that file imports the agent classes, and container-agent.ts imports this one (an import cycle). */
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
