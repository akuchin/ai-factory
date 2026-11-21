import pg from 'pg';
import type { StreamMessage } from '@ai-factory/shared';
import { CHANGES_CHANNEL } from '../db/changes';
import { errorMessage, log } from '../util';

export interface ChangeSource {
  subscribe(fn: (m: StreamMessage) => void): () => void;
}

export interface ListenClient {
  on(event: 'notification', fn: (n: { payload?: string }) => void): unknown;
  on(event: 'error', fn: (err: Error) => void): unknown;
  connect(): Promise<unknown>;
  query(sql: string): Promise<unknown>;
  end(): Promise<void>;
}

export interface ChangeHubOptions {
  newClient?: () => ListenClient;
  minDelayMs?: number;
  maxDelayMs?: number;
}

/** One Postgres LISTEN connection for all board streams. */
export class ChangeHub {
  private readonly clients = new Set<(m: StreamMessage) => void>();
  private conn: ListenClient | null = null;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private delay: number;
  private readonly newClient: () => ListenClient;

  constructor(url: string, opts: ChangeHubOptions = {}) {
    this.newClient = opts.newClient ?? (() => new pg.Client({ connectionString: url }));
    this.minDelayMs = opts.minDelayMs ?? 1000;
    this.maxDelayMs = opts.maxDelayMs ?? 30000;
    this.delay = this.minDelayMs;
  }

  private async connectOnce(): Promise<void> {
    const client = this.newClient();
    client.on('notification', (n) => {
      if (client !== this.conn) return;
      const type = n.payload as StreamMessage['type'];
      for (const c of this.clients) c({ type });
    });
    client.on('error', (err) => {
      if (client !== this.conn) return;
      log('http', `LISTEN connection error: ${errorMessage(err)}. Reconnecting.`);
      this.conn = null;
      client.end().catch(() => undefined);
      this.scheduleReconnect();
    });
    try {
      await client.connect();
      await client.query(`listen ${CHANGES_CHANNEL}`);
    } catch (err) {
      client.end().catch(() => undefined);
      throw err;
    }
    if (this.stopped) {
      client.end().catch(() => undefined);
      return;
    }
    this.conn = client;
  }

  async start(): Promise<void> {
    await this.connectOnce();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connectOnce().then(
        () => {
          if (this.stopped) return;
          this.delay = this.minDelayMs;
          log('http', 'LISTEN connection is up again.');
          for (const c of this.clients) {
            c({ type: 'tasks' });
            c({ type: 'runners' });
            c({ type: 'repositories' });
          }
        },
        (err) => {
          log('http', `LISTEN reconnect failed: ${errorMessage(err)}`);
          this.delay = Math.min(this.delay * 2, this.maxDelayMs);
          this.scheduleReconnect();
        },
      );
    }, this.delay);
  }

  subscribe(fn: (m: StreamMessage) => void): () => void {
    this.clients.add(fn);
    return () => this.clients.delete(fn);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const conn = this.conn;
    this.conn = null;
    await conn?.end().catch(() => undefined);
  }
}
