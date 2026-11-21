import { SPEC_APPROVAL_TITLES, type RunnerPowerState, type SpecApprovalKind, type TaskState } from '@ai-factory/shared';

export function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export const cost = (usd: number) => `$${usd.toFixed(usd < 1 ? 3 : 2)}`;

export function tokens(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 5) return 'now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

const POWER_COLOR: Record<RunnerPowerState, 'success' | 'warning' | 'info'> = {
  ready: 'success',
  starting: 'warning',
  stopping: 'warning',
  stopped: 'info',
};

export const powerColor = (state: RunnerPowerState) => POWER_COLOR[state];

export const time = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export const date = (iso: string) =>
  new Date(iso).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const taskWorkMs = (t: { runMs: number; activeRunStartedAt: string | null }, now: number): number =>
  t.runMs + (t.activeRunStartedAt ? now - Date.parse(t.activeRunStartedAt) : 0);

export const countOrDash = (n: number) => (n === 0 ? '—' : String(n));

export const specApprovalShort = (k: SpecApprovalKind | null) => (k ? SPEC_APPROVAL_TITLES[k].short : '—');

// Copies of the notes in apps/factory/src/temporal/workflows.ts that only repeat the state.
const STANDARD_NOTES: Partial<Record<TaskState, string>> = {
  merged: 'The PR is merged.',
  pr_ready: 'The PR is open again.',
  cancelled: 'Cancelled by a person.',
};

export function stateNote(state: TaskState, note: string | null): string | null {
  const text = note?.trim();
  if (!text || text === STANDARD_NOTES[state]) return null;
  return text;
}
