export class AbortError extends Error {
  constructor(message = 'The operation was cancelled.') {
    super(message);
    this.name = 'AbortError';
  }
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function log(scope: string, message: string, extra?: unknown): void {
  const line = `${new Date().toISOString()} [${scope}] ${message}`;
  if (extra === undefined) console.log(line);
  else console.log(line, extra);
}

export function iso(d: Date): string;
export function iso(d: Date | null): string | null;
export function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}

export function httpStatus(err: unknown): number | undefined {
  return typeof err === 'object' && err !== null && 'status' in err
    ? Number((err as { status: unknown }).status)
    : undefined;
}

export async function retry<T>(what: string, fn: () => Promise<T>, attempts = 60): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= attempts) throw err;
      log('main', `${what} is not available (${errorMessage(err)}). Attempt ${i}/${attempts}.`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

const RETRY_WAITS_MS = [1000, 4000];

export async function withRetries(work: () => Promise<void>, waitsMs: number[] = RETRY_WAITS_MS): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (err) {
      if (attempt >= waitsMs.length) throw err;
      await new Promise((r) => setTimeout(r, waitsMs[attempt]));
    }
  }
}
