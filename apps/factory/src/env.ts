export const envNotSetMessage = (name: string) => `The environment variable ${name} is not set.`;

export function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(envNotSetMessage(name));
  return value;
}
