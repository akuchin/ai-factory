import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import type { PipelineStep } from '@ai-factory/shared';
import { type Config, type RepoConfig, SECRET_REF, secretEnv } from './config';
import { errorMessage } from './util';

const dec = new TextDecoder();
const enc = new TextEncoder();

export interface StepSecrets {
  files: { secret: string; path: string; content: Uint8Array }[];
  env: Record<string, string>;
}

export const NO_SECRETS: StepSecrets = { files: [], env: {} };

export class SecretError extends Error {}

export function grantedSecrets(config: Pick<Config, 'environments'>, repo: Pick<RepoConfig, 'environment'>): string[] {
  const env = repo.environment ? config.environments[repo.environment] : undefined;
  if (!env) return [];
  return [...new Set([...env.files.map((f) => f.secret), ...Object.values(secretEnv(env.env))])];
}

export function repoSecrets(
  config: Pick<Config, 'environments' | 'mcpServers'>,
  repo: Pick<RepoConfig, 'environment' | 'mcp'>,
): string[] {
  const names = new Set(grantedSecrets(config, repo));
  for (const n of repo.mcp ?? []) {
    const server = config.mcpServers[n];
    if (!server) continue;
    const values = Object.values('command' in server ? (server.env ?? {}) : (server.headers ?? {}));
    for (const v of values) for (const m of v.matchAll(SECRET_REF)) if (m[1]) names.add(m[1]);
  }
  return [...names];
}

export function secretSourceProblem(
  config: Pick<Config, 'secrets'>,
  name: string,
  processEnv: NodeJS.ProcessEnv = process.env,
): string | null {
  const source = config.secrets[name];
  if (!source) return `The secret ${name} does not exist in factory.yaml.`;
  if ('file' in source) {
    const path = expandHome(source.file);
    try {
      accessSync(path, constants.R_OK);
      if (!statSync(path).isFile()) return `Cannot read the file ${path} of the secret ${name}: not a file.`;
      return null;
    } catch (err) {
      return `Cannot read the file ${path} of the secret ${name}: ${(err as NodeJS.ErrnoException).code ?? 'error'}.`;
    }
  }
  return processEnv[source.env]
    ? null
    : `The secret ${name} needs the environment variable ${source.env} of the factory. It is not set.`;
}

function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') ? homedir() + path.slice(1) : path;
}

export function readSecret(
  config: Pick<Config, 'secrets'>,
  name: string,
  processEnv: NodeJS.ProcessEnv = process.env,
): Uint8Array {
  const source = config.secrets[name];
  if (!source) throw new SecretError(`The secret ${name} does not exist in factory.yaml.`);
  if ('file' in source) {
    try {
      return new Uint8Array(readFileSync(expandHome(source.file)));
    } catch (err) {
      throw new SecretError(
        `Cannot read the file of the secret ${name}: ` + `${(err as NodeJS.ErrnoException).code ?? errorMessage(err)}.`,
      );
    }
  }
  const v = processEnv[source.env];
  if (!v)
    throw new SecretError(
      `The secret ${name} needs the environment variable ${source.env} of the factory. It is not set.`,
    );
  return enc.encode(v);
}

export function resolveStepSecrets(
  config: Pick<Config, 'environments' | 'secrets'>,
  repo: Pick<RepoConfig, 'repo' | 'environment'>,
  step: Pick<PipelineStep, 'name' | 'secrets'>,
  processEnv: NodeJS.ProcessEnv = process.env,
): StepSecrets {
  const wanted = step.secrets ?? [];
  if (wanted.length === 0) return NO_SECRETS;
  const granted = new Set(grantedSecrets(config, repo));
  const missing = wanted.filter((s) => !granted.has(s));
  if (missing.length) {
    throw new SecretError(
      `The step ${step.name} needs the secrets ${missing.join(', ')}, ` +
        `but the environment of ${repo.repo} does not grant them. Change factory.yaml.`,
    );
  }
  const environmentName = repo.environment;
  const environment = environmentName ? config.environments[environmentName] : undefined;
  if (!environment) throw new SecretError(`The repository ${repo.repo} has no environment.`);
  const want = new Set(wanted);
  const files = environment.files
    .filter((f) => want.has(f.secret))
    .map((f) => ({ ...f, content: readSecret(config, f.secret, processEnv) }));
  const env: Record<string, string> = {};
  for (const [name, secret] of Object.entries(secretEnv(environment.env))) {
    if (want.has(secret)) env[name] = dec.decode(readSecret(config, secret, processEnv));
  }
  return { files, env };
}

export function secretValues(text: string): string[] {
  const out = new Set<string>();
  const whole = text.trim();
  if (whole && !whole.includes('\n')) out.add(whole);
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';') || /^\[[^\]]*\]$/.test(line)) continue;
    const m = /^[A-Za-z0-9_.-]+\s*[=:]\s*(.+)$/.exec(line);
    out.add((m?.[1] ?? line).trim().replace(/^(['"])(.*)\1$/, '$2'));
  }
  return [...out];
}

export function describeSecrets(s: StepSecrets): string {
  const parts = [...s.files.map((f) => `${f.secret} in ${f.path}`), ...Object.keys(s.env).map((n) => `$${n}`)];
  return parts.join(', ');
}
