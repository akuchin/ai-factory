import { createHash, randomBytes } from 'node:crypto';
import { chmod, chown, mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  SettingsCheckDto,
  SettingsFileDto,
  SettingsHistoryFileDto,
  SettingsHistoryItemDto,
  SettingsReloadDto,
  SettingsSaveDto,
} from '@ai-factory/shared';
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

const HISTORY_NAME = /^factory\.(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.yaml$/;

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// Seconds are the finest part of the name, so a clash moves the time forward and the name order stays the save order.
function historyName(date: Date): string {
  return `factory.${date
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/[-:]/g, '')}.yaml`;
}

interface Checked extends SettingsCheckDto {
  next: Config | null;
}

/** The pool reads the labels at each try to get a slot, so only a change of labels applies with no restart. */
function onlyLabelsChanged(before: Config['runners'], after: Config['runners']): boolean {
  const bare = (list: Config['runners']) => list.map(({ labels: _, ...r }) => r);
  return !isDeepStrictEqual(before, after) && isDeepStrictEqual(bare(before), bare(after));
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
    return { text: bytes.toString('utf8'), hash: sha256(bytes) };
  }

  save(text: string, hash: string): Promise<{ kind: 'conflict'; hash: string | null } | SettingsSaveDto> {
    return this.serial(async () => {
      let old: Buffer;
      try {
        old = await readFile(this.path);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'conflict', hash: null };
        throw err;
      }
      const current = sha256(old);
      if (current !== hash) return { kind: 'conflict', hash: current };
      const bytes = Buffer.from(text, 'utf8');
      const result = await this.applyNow(text, async () => {
        await this.keepHistory(old);
        await this.writeAtomic(bytes);
      });
      return { ...result, hash: sha256(bytes) };
    });
  }

  async history(): Promise<SettingsHistoryItemDto[]> {
    const dir = this.historyDir();
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const items = await Promise.all(
      names
        .filter((name) => HISTORY_NAME.test(name))
        .sort()
        .reverse()
        .map(async (name) => {
          const m = HISTORY_NAME.exec(name) as RegExpExecArray;
          const time = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
          const size = await stat(join(dir, name)).then(
            (s) => s.size,
            () => null,
          );
          return size === null ? null : { name, time, size };
        }),
    );
    return items.filter((i): i is SettingsHistoryItemDto => i !== null);
  }

  async historyFile(name: string): Promise<SettingsHistoryFileDto | null> {
    if (!HISTORY_NAME.test(name)) return null;
    try {
      return { name, text: await readFile(join(this.historyDir(), name), 'utf8') };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  isHistoryName(name: string): boolean {
    return HISTORY_NAME.test(name);
  }

  private historyDir(): string {
    return join(dirname(this.path), 'history');
  }

  private async keepHistory(old: Buffer): Promise<void> {
    const dir = this.historyDir();
    await mkdir(dir, { recursive: true });
    const date = new Date();
    date.setUTCMilliseconds(0);
    for (;;) {
      try {
        await writeFile(join(dir, historyName(date)), old, { flag: 'wx' });
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        date.setTime(date.getTime() + 1000);
      }
    }
    const names = (await readdir(dir)).filter((n) => HISTORY_NAME.test(n)).sort();
    for (const name of names.slice(0, Math.max(0, names.length - this.holder.current().settingsHistory)))
      await unlink(join(dir, name));
  }

  private async writeAtomic(bytes: Buffer): Promise<void> {
    const tmp = join(dirname(this.path), `.factory.yaml.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
    let renamed = false;
    try {
      const old = await stat(this.path);
      const file = await open(tmp, 'w', old.mode & 0o777);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      // Not root: the owner stays the process user. The save goes on.
      await chown(tmp, old.uid, old.gid).catch(() => undefined);
      await chmod(tmp, old.mode & 0o7777);
      await rename(tmp, this.path);
      renamed = true;
    } finally {
      if (!renamed) await unlink(tmp).catch(() => undefined);
    }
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

  private async applyNow(text: string, persist?: () => Promise<void>): Promise<SettingsReloadDto> {
    const { next, ...check } = this.check(text);
    if (!next) return this.refuse(check.errors);
    await persist?.();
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
    const labelsOnly = onlyLabelsChanged(current.runners, fresh.runners);
    const next: Config = {
      ...fresh,
      ...(Object.fromEntries(KEPT.map((k) => [k, current[k]])) as Pick<Config, (typeof KEPT)[number]>),
      ...(labelsOnly ? { runners: fresh.runners } : {}),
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
    const restart = changed.filter(
      (k) => (RESTART_KEYS as readonly string[]).includes(k) && !(labelsOnly && k === 'runners'),
    );
    return { errors: [], changed, restart, missingEnv: missingEnvNames(fresh, this.env), next };
  }
}
