import { isDeepStrictEqual } from 'node:util';
import type { Config } from './config';
import { describeAuth, type GitHubTokens } from './github/auth';
import type { Store } from './db/store';
import { errorMessage, log } from './util';

type Listener = (next: Config, prev: Config) => void | Promise<void>;

export class ConfigHolder {
  private value: Config;
  private listeners: Listener[] = [];

  constructor(initial: Config) {
    this.value = initial;
  }

  current(): Config {
    return this.value;
  }

  async replace(next: Config): Promise<void> {
    const prev = this.value;
    this.value = next;
    // A copy: a listener can remove itself or add another one during the loop.
    for (const listener of [...this.listeners]) {
      try {
        await listener(next, prev);
      } catch (err) {
        log('config', `A listener of the configuration change failed: ${errorMessage(err)}`);
      }
    }
  }

  onReplace(listener: Listener): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }
}

export const repositoryRows = (config: Config) =>
  config.repositories.map((r) => ({ ...r, auth: describeAuth(r.auth) }));

export async function onRepositoriesReplaced(
  deps: {
    store: Pick<Store, 'syncRepositories'>;
    checker: { checkRepos(repos: string[]): Promise<void> };
    tokens: Pick<GitHubTokens, 'missingEnv'>;
  },
  next: Config,
  prev: Config,
): Promise<void> {
  const before = new Map(prev.repositories.map((r) => [r.repo, r]));
  const after = new Map(next.repositories.map((r) => [r.repo, r]));
  const added = [...after.keys()].filter((n) => !before.has(n));
  const removed = [...before.keys()].filter((n) => !after.has(n));
  const changed = [...after.keys()].filter((n) => before.has(n) && !isDeepStrictEqual(before.get(n), after.get(n)));
  await deps.store.syncRepositories(repositoryRows(next));
  if (added.length) log('config', `Added repositories: ${added.join(', ')}`);
  if (removed.length) log('config', `Removed repositories: ${removed.join(', ')}`);
  for (const r of next.repositories.filter((x) => added.includes(x.repo))) {
    const missing = deps.tokens.missingEnv(r.auth);
    if (missing) log('config', `Warning: ${missing} is not set. ${r.repo} cannot be polled.`);
  }
  const toCheck = [...added, ...changed];
  if (toCheck.length) await deps.checker.checkRepos(toCheck);
}
