import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import type { PipelineStep } from '@ai-factory/shared';
import type { Config, RepoConfig } from './config';

const dec = new TextDecoder();
const enc = new TextEncoder();

/** The project secrets of one run. The values come from the factory machine at the start of the run. */
export interface StepSecrets {
  /** The files that the factory puts in the container, with their paths in the container. */
  files: { secret: string; path: string; content: Uint8Array }[];
  /** The environment variables of the prepare script and of the agent. */
  env: Record<string, string>;
}

export const NO_SECRETS: StepSecrets = { files: [], env: {} };

/** A secret that the factory cannot give. It is a problem of the configuration, so a repeat does not help. */
export class SecretError extends Error {}

/** The names of the secrets that the environment of the repository grants. */
export function grantedSecrets(config: Pick<Config, 'environments'>, repo: Pick<RepoConfig, 'environment'>): string[] {
  const env = repo.environment ? config.environments[repo.environment] : undefined;
  if (!env) return [];
  return [...new Set([...env.files.map((f) => f.secret), ...Object.values(env.env)])];
}

function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') ? homedir() + path.slice(1) : path;
}

/**
 * Reads the secrets that the step needs. The step gets only the secrets in its list,
 * and only if the environment of the repository grants them.
 */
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
  const environment = config.environments[repo.environment!]!;
  const value = (name: string): Uint8Array => {
    const source = config.secrets[name];
    if (!source) throw new SecretError(`The secret ${name} does not exist in factory.yaml.`);
    if ('file' in source) {
      try {
        return new Uint8Array(readFileSync(expandHome(source.file)));
      } catch (err) {
        throw new SecretError(
          `Cannot read the file of the secret ${name}: ` +
            `${(err as NodeJS.ErrnoException).code ?? (err as Error).message}.`,
        );
      }
    }
    const v = processEnv[source.env];
    if (!v)
      throw new SecretError(
        `The secret ${name} needs the environment variable ${source.env} of the factory. It is not set.`,
      );
    return enc.encode(v);
  };
  const want = new Set(wanted);
  const files = environment.files.filter((f) => want.has(f.secret)).map((f) => ({ ...f, content: value(f.secret) }));
  const env: Record<string, string> = {};
  for (const [name, secret] of Object.entries(environment.env)) {
    if (want.has(secret)) env[name] = dec.decode(value(secret));
  }
  return { files, env };
}

/**
 * The values in a secret that the event log must hide. A file such as .edgerc has lines "key = value":
 * each value is a secret. Other lines are secrets as a whole.
 */
export function secretValues(text: string): string[] {
  const out = new Set<string>();
  const whole = text.trim();
  if (whole && !whole.includes('\n')) out.add(whole);
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';') || /^\[[^\]]*\]$/.test(line)) continue;
    const m = /^[A-Za-z0-9_.-]+\s*[=:]\s*(.+)$/.exec(line);
    out.add((m ? m[1]! : line).trim().replace(/^(['"])(.*)\1$/, '$2'));
  }
  return [...out];
}

/** The text for the run log: the names and the paths, never the values. */
export function describeSecrets(s: StepSecrets): string {
  const parts = [...s.files.map((f) => `${f.secret} in ${f.path}`), ...Object.keys(s.env).map((n) => `$${n}`)];
  return parts.join(', ');
}
