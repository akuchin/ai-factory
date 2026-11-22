import type pg from 'pg';
import type { StreamMessage } from '@ai-factory/shared';

export const CHANGES_CHANNEL = 'factory_changes';

export class Changes {
  constructor(private readonly pool: pg.Pool) {}

  async notify(message: StreamMessage['type']): Promise<void> {
    await this.pool.query('select pg_notify($1, $2)', [CHANGES_CHANNEL, message]);
  }

  async labelsChanged(): Promise<void> {
    await Promise.all([this.notify('runners'), this.notify('repositories')]);
  }
}
