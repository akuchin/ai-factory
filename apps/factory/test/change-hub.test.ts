import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamMessage } from '@ai-factory/shared';
import { ChangeHub, type ListenClient } from '../src/events/change-hub';

class Fake implements ListenClient {
  ended = 0;
  failConnect = false;
  pendingConnect: (() => void) | null = null;
  holdConnect = false;
  private n: ((n: { payload?: string }) => void) | null = null;
  private e: ((err: Error) => void) | null = null;
  on(event: string, fn: (...a: never[]) => void): this {
    if (event === 'notification') this.n = fn as never;
    else this.e = fn as never;
    return this;
  }
  async connect() {
    if (this.holdConnect) await new Promise<void>((r) => (this.pendingConnect = r));
    if (this.failConnect) throw new Error('down');
  }
  async query() {}
  async end() {
    this.ended++;
  }
  emitError() {
    this.e?.(new Error('lost'));
  }
  notify(payload: string) {
    this.n?.({ payload });
  }
}

const MIN = 100;
const MAX = 1000;

function make(setupClient: (c: Fake, i: number) => void = () => undefined) {
  const clients: Fake[] = [];
  const hub = new ChangeHub('x', {
    minDelayMs: MIN,
    maxDelayMs: MAX,
    newClient: () => {
      const c = new Fake();
      setupClient(c, clients.length);
      clients.push(c);
      return c;
    },
  });
  const msgs: string[] = [];
  hub.subscribe((m: StreamMessage) => msgs.push(m.type));
  return { hub, clients, msgs };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ChangeHub', () => {
  it('reconnects with a growing wait and reloads the lists (R1, R2, R3, R6)', async () => {
    const { hub, clients, msgs } = make((c, i) => (c.failConnect = i === 1 || i === 2));
    await hub.start();
    clients[0]!.emitError();
    expect(clients[0]!.ended).toBe(1);
    await vi.advanceTimersByTimeAsync(MIN - 1);
    expect(clients).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(clients).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2 * MIN - 1);
    expect(clients).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(clients).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(4 * MIN - 1);
    expect(clients).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(clients).toHaveLength(4);
    expect(clients[1]!.ended).toBe(1);
    expect(clients[2]!.ended).toBe(1);
    expect(msgs).toEqual(['tasks', 'runners', 'repositories']);
    clients[3]!.notify('tasks');
    expect(msgs).toHaveLength(4);
  });

  it('starts again at the minimum wait after a success, and caps the wait (R3)', async () => {
    const { hub, clients } = make((c, i) => (c.failConnect = i >= 1 && i <= 7));
    await hub.start();
    clients[0]!.emitError();
    await vi.advanceTimersByTimeAsync((1 + 2 + 4 + 8) * MIN + 3 * MAX);
    expect(clients).toHaveLength(8);
    await vi.advanceTimersByTimeAsync(MAX - 1);
    expect(clients).toHaveLength(8);
    await vi.advanceTimersByTimeAsync(1);
    expect(clients).toHaveLength(9);
    clients[8]!.emitError();
    await vi.advanceTimersByTimeAsync(MIN);
    expect(clients).toHaveLength(10);
  });

  it('makes one reconnect for two errors (R4)', async () => {
    const { hub, clients } = make();
    await hub.start();
    clients[0]!.emitError();
    clients[0]!.emitError();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(clients).toHaveLength(2);
  });

  it('ignores events of an old client (R5)', async () => {
    const { hub, clients, msgs } = make();
    await hub.start();
    clients[0]!.emitError();
    await vi.advanceTimersByTimeAsync(MIN);
    msgs.length = 0;
    clients[0]!.notify('tasks');
    clients[0]!.emitError();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(msgs).toEqual([]);
    expect(clients).toHaveLength(2);
  });

  it('makes no client after stop() in a wait (R7)', async () => {
    const { hub, clients } = make();
    await hub.start();
    clients[0]!.emitError();
    await hub.stop();
    await vi.advanceTimersByTimeAsync(60 * MAX);
    expect(clients).toHaveLength(1);
  });

  it('ends the client when stop() came during connect (R7)', async () => {
    const { hub, clients, msgs } = make((c, i) => (c.holdConnect = i === 1));
    await hub.start();
    clients[0]!.emitError();
    await vi.advanceTimersByTimeAsync(MIN);
    expect(clients).toHaveLength(2);
    await hub.stop();
    clients[1]!.pendingConnect?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(clients[1]!.ended).toBe(1);
    expect(msgs).toEqual([]);
    await vi.advanceTimersByTimeAsync(60 * MAX);
    expect(clients).toHaveLength(2);
  });

  it('rejects at the first failure and does not retry (R9)', async () => {
    const { hub, clients } = make((c) => (c.failConnect = true));
    await expect(hub.start()).rejects.toThrow('down');
    await vi.advanceTimersByTimeAsync(60 * MAX);
    expect(clients).toHaveLength(1);
  });

  it('gives a notification to each subscriber (R13)', async () => {
    const { hub, clients } = make();
    const second: StreamMessage[] = [];
    hub.subscribe((m) => second.push(m));
    await hub.start();
    clients[0]!.notify('runners');
    expect(second).toEqual([{ type: 'runners' }]);
  });

  it('stops the delivery after the unsubscribe, for that subscriber only (R14)', async () => {
    const { hub, clients, msgs } = make();
    const second: StreamMessage[] = [];
    const unsubscribe = hub.subscribe((m) => second.push(m));
    await hub.start();
    unsubscribe();
    clients[0]!.notify('tasks');
    expect(second).toEqual([]);
    expect(msgs).toEqual(['tasks']);
  });

  it('ends the current connection one time at stop() (R15)', async () => {
    const { hub, clients } = make();
    await hub.start();
    await hub.stop();
    expect(clients[0]!.ended).toBe(1);
  });
});
