// The browser can block localStorage (a private window, blocked site data): then
// the access or the call throws. The value then lives only in the URL or in the page session.
export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {}
}
