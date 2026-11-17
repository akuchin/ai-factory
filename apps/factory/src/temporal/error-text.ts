export function errorText(err: unknown): string {
  if (err instanceof Error) {
    const cause = err.cause;
    return cause instanceof Error ? `${err.message}: ${cause.message}` : err.message;
  }
  return String(err);
}
