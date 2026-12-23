export type Probe<T> = { ok: true; value: T } | { ok: false; status: number | undefined; message: string };
