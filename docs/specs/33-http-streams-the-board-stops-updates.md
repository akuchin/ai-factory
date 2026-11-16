## Summary

**Problem**
- When the database connection for board changes breaks, the factory tries to connect again only one time. If this try fails (for example, PostgreSQL still restarts), the dashboard board gets no more live updates until a restart of the factory. Nothing shows the problem.
- When a browser closes the live log of a run very early, the server can continue to read the log file each 300 ms until the run ends, or forever for a run that never ends.

**Idea**
- The board listener tries to connect again and again, with a wait that becomes longer after each failure, until the connection is up. It closes the broken connection, and it stops all tries at shutdown. After a reconnect, it tells all open boards to read the lists again, so changes during the outage are not lost.
- The live log route checks if the browser is still connected before each read, also after the first read. When the browser is gone, the route stops its timer.

**What the agent will do**
1. Change the board listener in `apps/factory/src/http/server.ts` so that it retries with a growing wait, closes the broken connection, sends a "reload all" message after a reconnect, and cancels the pending try at shutdown.
2. Change the live log route in the same file so that it stops when the browser has disconnected, before and after the timer starts.
3. Let tests give the listener a fake database connection and short waits, and export the listener for the tests.
4. Add tests for the listener and for the live log route in `apps/factory/test/`.
5. Record the retry decision in `docs/DECISIONS.md`.

**Result**
- PostgreSQL restarts: the board stays silent until the factory restarts → the board gets updates again some seconds after PostgreSQL is back.
- A browser closes a live log: the server can read the file forever → the server stops at once.

**No change**
- The dashboard, the API paths and their messages, the database schema, the first connection at the factory start (a failure still stops the start), and the pipeline settings.

**Risks and assumptions**
- During an outage, the factory writes one log line for each failed try. The longest wait (30 seconds) keeps the log short.
- A "reload all" message after a reconnect causes one extra list read in each open board. This is cheap.

## Goal

The board stream recovers by itself after a loss of the database `LISTEN` connection. The live log route has no timer and no file read after the client disconnects.

## Current behavior

File: `apps/factory/src/http/server.ts`.

`ChangeHub` (lines 51-81, not exported):
- `start()` makes a new `pg.Client`, adds the `notification` and `error` handlers, connects, and runs `listen factory_changes`.
- On an `error` event, the handler sets `this.conn = null` and calls `setTimeout(() => void this.start().catch(() => undefined), 2000)`. If this `start()` fails, nothing tries again. The `error` event of `pg.Client` does not come for a failed `connect()`; the promise rejects. So after one failed reconnect, the hub never connects again.
- The broken client is not closed (`end()` is not called).
- The timer is not kept. `stop()` only ends `this.conn`. A reconnect can occur after `stop()`.
- While the hub is down, the board streams stay open and get no messages. The browser does not reconnect, because the HTTP stream is still open. Changes during the outage are lost.

`GET /api/runs/:runId/events` (lines 335-376):
- `sse()` registers `closed = true` on `req.raw` `close`. The route then awaits the first `pump()`.
- `stream.onClose(() => clearInterval(timer))` is registered only after the timer starts. If the client disconnects during the first `pump()`, the `close` event already fired, so the handler never runs.
- The timer callback does not check `stream.closed`. It reads the log each 300 ms until `run.finished` appears or a read fails.

## Required behavior

- The hub keeps one live `LISTEN` connection while it is not stopped. After a loss, it retries until it succeeds or until `stop()`.
- The live log route does no read after the client disconnects, and clears its timer.

## Requirements

R1. When the `LISTEN` connection gives an `error` event, the hub calls `end()` on that client (errors from `end()` are ignored) and schedules one reconnect.

R2. When a reconnect fails (at `connect()` or at `listen`), the hub calls `end()` on the failed client and schedules the next reconnect. The hub continues to retry until a reconnect succeeds.

R3. The wait before a reconnect starts at 1000 ms and doubles after each failed reconnect, to a maximum of 30000 ms. After a successful connection, the next loss starts again at 1000 ms. Tests can set other values.

R4. Only one reconnect is pending at a time. Two `error` events, or an `error` event and a rejected `connect()` for the same loss, schedule one reconnect.

R5. An `error` event or a `notification` from a client that is not the current client has no effect.

R6. After a successful reconnect, the hub sends `{ type: 'tasks' }`, `{ type: 'runners' }`, and `{ type: 'repositories' }` one time to each subscriber. The first connection at start does not send them.

R7. `stop()` sets a stopped flag, clears the pending reconnect timer, and ends the current client. After `stop()`, the hub does not make a new client. A reconnect that is in progress during `stop()` ends its client when it completes and does not keep it.

R8. Each failed connection and each failed reconnect writes one log line with `log('http', ...)`. A successful reconnect writes one log line.

R9. The first `start()` from `startHttpServer` still rejects if the first connection fails. The factory start behavior does not change.

R10. In the live log route, if `stream.closed` is true after the first `pump()`, the route returns and starts no timer.

R11. In the live log route, the timer callback first checks `stream.closed`. If it is true, it calls `clearInterval(timer)` and does no read.

R12. After a client disconnect, the live log route calls `LogTail.read` at most one more time (a read that was already in progress).

## Design

### ChangeHub

Export `ChangeHub` from `server.ts`. Add an options object to the constructor:

```ts
interface ListenClient {
  on(event: 'notification', fn: (n: { payload?: string }) => void): unknown;
  on(event: 'error', fn: (err: Error) => void): unknown;
  connect(): Promise<unknown>;
  query(sql: string): Promise<unknown>;
  end(): Promise<void>;
}

interface ChangeHubOptions {
  newClient?: () => ListenClient; // default: () => new pg.Client({ connectionString: url })
  minDelayMs?: number;            // default 1000
  maxDelayMs?: number;            // default 30000
}
```

Fields: `conn`, `stopped`, `timer`, `delay`.

```mermaid
stateDiagram-v2
    [*] --> Connecting: start()
    Connecting --> Listening: connect and listen OK
    Connecting --> Waiting: failure (end client)
    Listening --> Waiting: error event (end client)
    Waiting --> Connecting: timer fires
    Waiting --> Stopped: stop() clears timer
    Listening --> Stopped: stop() ends client
    Connecting --> Stopped: stop() (client ended when connect completes)
    Stopped --> [*]
```

- `connectOnce()`: makes a client, adds handlers that check `client === this.conn` (R5), connects, runs `listen`. On failure, it calls `client.end().catch(() => undefined)` and throws. If `this.stopped` is true after the connect, it ends the client and returns (R7).
- `start()`: calls `connectOnce()`. A failure rejects (R9).
- `scheduleReconnect()`: returns if `this.stopped` or `this.timer` is set (R4). Sets `this.timer = setTimeout(...)` with `this.delay`. The timer callback sets `this.timer = null`, calls `connectOnce()`. On success: `this.delay = minDelayMs`, log, send the three messages to all subscribers (R6). On failure: log, `this.delay = Math.min(this.delay * 2, maxDelayMs)`, `scheduleReconnect()` (R2, R3).
- The `error` handler of the current client: log, set `this.conn = null`, end the client, call `scheduleReconnect()` (R1).
- `stop()`: `this.stopped = true`, `clearTimeout(this.timer)`, end `this.conn` (R7).

### Live log route

In `GET /api/runs/:runId/events`:
- After `await pump()` and the `finished` check: `if (stream.closed) return;` (R10).
- At the start of the interval callback, before the `inFlight` check: `if (stream.closed) return clearInterval(timer);` (R11).
- Keep `stream.onClose(() => clearInterval(timer))`. It covers a disconnect after the timer starts.

### Documents

- `docs/DECISIONS.md`, near "HTTP input checks" or the SSE points: add that the board listener retries with a back-off from 1 s to 30 s, ends the broken client, and sends one message of each type after a reconnect, so the dashboard reads the lists again. Add that the live log route stops at a disconnect.
- `docs/ARCHITECTURE.md`: add one point under "Live updates in the dashboard" about the reconnect of the hub.

## Tests

New file `apps/factory/test/change-hub.test.ts`, with fake clients and `vi.useFakeTimers()`:
- T1 (R1, R2, R3): the first client connects. It emits `error`. The next two clients fail at `connect()`. The third reconnect succeeds. Check the waits 1000, 2000, 4000 ms, and that `end()` was called on the broken client and on the two failed clients.
- T2 (R6): after T1, a subscriber gets `tasks`, `runners`, and `repositories` one time each. A notification on the new client reaches the subscriber.
- T3 (R3): after a successful reconnect, the next loss waits 1000 ms again. The wait does not go above `maxDelayMs`.
- T4 (R4): two `error` events on the same client make one new client.
- T5 (R5): an `error` event or a notification from an old client after a reconnect has no effect.
- T6 (R7): `stop()` during a wait: advance the timers, no new client is made. `stop()` during a pending `connect()`: when the connect resolves, the client is ended.
- T7 (R9): `start()` rejects when the first connect fails, and no reconnect is scheduled.

In `apps/factory/test/http.test.ts` (live log, with `app.listen({ port: 0, host: '127.0.0.1' })` and a real HTTP client, a temporary log file without `run.finished`, and `vi.spyOn(LogTail.prototype, 'read')`):
- T8 (R10, R12): the first `read` waits until the client has disconnected. After that, wait 1000 ms. `read` was called only one time.
- T9 (R11, R12): the client stays connected until `read` was called at least two times, then disconnects. Wait 1000 ms. `read` was called at most one more time after the disconnect.

All existing tests, the type check, and the lint pass.

## Out of scope

- A sign on the dashboard that the board stream is down.
- A retry of the first connection at the factory start.
- Changes to the dashboard code, the `sse()` helper format, or `LogTail`.
- A health check of the `LISTEN` connection (for example a periodic query) to find a silent loss.
