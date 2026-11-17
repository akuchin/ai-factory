export const GITHUB_REQUEST_TIMEOUT_MS = 30_000;

export function fetchWithTimeout(
  url: string | URL | Request,
  init: RequestInit = {},
  timeoutMs = GITHUB_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(url, { ...init, signal }).catch((err: unknown) => {
    if (timeout.aborted) throw new Error(`The GitHub request took more than ${timeoutMs} ms: ${String(url)}`);
    throw err;
  });
}
