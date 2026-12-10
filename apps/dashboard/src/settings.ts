import type { SettingsError } from '@ai-factory/shared';
import { diffLines } from 'diff';

export type SettingsWrite<T> =
  | { kind: 'done'; result: T }
  | { kind: 'conflict'; hash: string }
  | { kind: 'error'; message: string };

export function settingsStatus(status: number, body: unknown): SettingsWrite<unknown> | null {
  if (status === 200 || status === 422) return { kind: 'done', result: body };
  if (status === 409 && (body as { readOnly?: unknown }).readOnly === true)
    return { kind: 'error', message: String((body as { error?: unknown }).error ?? 'The configuration is read only.') };
  if (status === 409) return { kind: 'conflict', hash: String((body as { hash?: unknown }).hash ?? '') };
  return null;
}

export const errorLines = (errors: SettingsError[]): string[] =>
  errors.map((e) => `${e.key || '(file)'}: ${e.message}`);

interface DiffRow {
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

export function patchRows(patch: string): DiffRow[] {
  const lines = patch.split('\n');
  const body = lines.slice(
    Math.max(
      0,
      lines.findIndex((line) => line.startsWith('@@')),
    ),
  );
  return body
    .filter((line) => line !== '' && !line.startsWith('\\'))
    .map((line) => {
      if (line.startsWith('@@')) return { kind: 'same' as const, text: line };
      if (line.startsWith('+')) return { kind: 'add' as const, text: line.slice(1) };
      if (line.startsWith('-')) return { kind: 'remove' as const, text: line.slice(1) };
      return { kind: 'same' as const, text: line.slice(1) };
    });
}
