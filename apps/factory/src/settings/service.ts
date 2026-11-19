import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import type { SettingsCheckDto, SettingsFileDto, SettingsReloadDto } from '@ai-factory/shared';
import { agentErrors, type Config, missingEnvNames, parseConfigText, RESTART_KEYS, SETTING_KEYS } from '../config';
import type { ConfigHolder } from '../config-holder';
import { errorMessage, log } from '../util';

// Made one time at the start, or read from the environment of the process. A reload cannot change them.
const KEPT = [
  ...RESTART_KEYS,
  'sessionKey',
  'databaseUrl',
  'temporalAddress',
  'listenHost',
  'listenPort',
  'dataDir',
  'dashboardDir',
] as const;

interface Checked extends SettingsCheckDto {
  next: Config | null;
}

export class SettingsService {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly holder: ConfigHolder;
  private readonly path: string;
  private readonly env: NodeJS.ProcessEnv;

  constructor(deps: { holder: ConfigHolder; path: string; env?: NodeJS.ProcessEnv }) {
    this.holder = deps.holder;
    this.path = deps.path;
    this.env = deps.env ?? process.env;
  }

  async readFile(): Promise<SettingsFileDto> {
    const bytes = await readFile(this.path);
    return { text: bytes.toString('utf8'), hash: createHash('sha256').update(bytes).digest('hex') };
  }

  validate(text: string): SettingsCheckDto {
    const { next: _next, ...check } = this.check(text);
    return check;
  }

  apply(text: string): Promise<SettingsReloadDto> {
    return this.serial(() => this.applyNow(text));
  }

  reload(): Promise<SettingsReloadDto> {
    return this.serial(async () => {
      let text: string;
      try {
        text = await readFile(this.path, 'utf8');
      } catch (err) {
        return this.refuse([{ key: '', message: `Cannot read the configuration file: ${errorMessage(err)}` }]);
      }
      return this.applyNow(text);
    });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private refuse(errors: SettingsCheckDto['errors']): SettingsReloadDto {
    log(
      'settings',
      `The settings are not applied: ${errors.length} errors (${errors.map((e) => e.key || '""').join(', ')}).`,
    );
    return { applied: false, errors, changed: [], restart: [], missingEnv: [] };
  }

  private async applyNow(text: string): Promise<SettingsReloadDto> {
    const { next, ...check } = this.check(text);
    if (!next) return this.refuse(check.errors);
    if (check.changed.length > 0) await this.holder.replace(next);
    log(
      'settings',
      `Applied. Changed: ${check.changed.join(', ') || 'nothing'}. ` +
        `Need a restart: ${check.restart.join(', ') || 'nothing'}.`,
    );
    return { applied: true, ...check };
  }

  private check(text: string): Checked {
    const none = { changed: [], restart: [], missingEnv: [], next: null };
    const parsed = parseConfigText(text, this.env);
    if (!parsed.ok) return { errors: parsed.errors, ...none };
    const current = this.holder.current();
    const fresh = parsed.config;
    const next: Config = {
      ...fresh,
      ...(Object.fromEntries(KEPT.map((k) => [k, current[k]])) as Pick<Config, (typeof KEPT)[number]>),
      secretEnvNames: [...new Set([...current.secretEnvNames, ...fresh.secretEnvNames])],
    };
    const errors = agentErrors(next);
    if (errors.length > 0) return { errors, ...none };
    // Compared with `fresh`, not `next`: a kept key must show as changed, so that it shows as a restart key.
    const changed = SETTING_KEYS.flatMap((key) => {
      if (key !== 'repositories') return isDeepStrictEqual(fresh[key], current[key]) ? [] : [key];
      const before = new Map(current.repositories.map((r) => [r.repo, r]));
      const after = new Map(fresh.repositories.map((r) => [r.repo, r]));
      return [...new Set([...before.keys(), ...after.keys()])]
        .filter((name) => !isDeepStrictEqual(before.get(name), after.get(name)))
        .map((name) => `repositories.${name}`);
    });
    const restart = changed.filter((k) => (RESTART_KEYS as readonly string[]).includes(k));
    return { errors: [], changed, restart, missingEnv: missingEnvNames(fresh, this.env), next };
  }
}
