import type { Config } from './config';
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
