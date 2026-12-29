export interface IdleLimit {
  readonly signal: AbortSignal;
  touch(): void;
  stop(): void;
}

export function idleLimit(ms: number): IdleLimit {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const stop = () => clearTimeout(timer);
  const touch = () => {
    stop();
    timer = setTimeout(
      () => controller.abort(new Error(`The object store sent and received nothing for ${ms} ms.`)),
      ms,
    );
  };
  return { signal: controller.signal, touch, stop };
}

export async function withIdleLimit<T>(ms: number, work: (limit: IdleLimit) => Promise<T>): Promise<T> {
  const limit = idleLimit(ms);
  limit.touch();
  try {
    return await work(limit);
  } catch (err) {
    throw limit.signal.aborted ? limit.signal.reason : err;
  } finally {
    limit.stop();
  }
}
