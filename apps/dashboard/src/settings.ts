import type { SettingsError } from '@ai-factory/shared';
import { diffLines } from 'diff';

export type SettingsWrite<T> = { kind: 'done'; result: T } | { kind: 'conflict'; hash: string };

/** Null for any other status: the caller throws the error text. */
export function settingsStatus(status: number, body: unknown): SettingsWrite<unknown> | null {
  if (status === 200 || status === 422) return { kind: 'done', result: body };
  if (status === 409) return { kind: 'conflict', hash: String((body as { hash?: unknown }).hash ?? '') };
  return null;
}

export const errorLines = (errors: SettingsError[]): string[] =>
  errors.map((e) => `${e.key || '(file)'}: ${e.message}`);

export interface DiffRow {
  kind: 'add' | 'remove' | 'same';
  text: string;
}

export function diffRows(before: string, after: string): DiffRow[] {
  return diffLines(before, after).flatMap((part) => {
    let kind: DiffRow['kind'] = 'same';
    if (part.added) kind = 'add';
    else if (part.removed) kind = 'remove';
    const lines = part.value.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return lines.map((text) => ({ kind, text }));
  });
}
