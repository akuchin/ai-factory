import { describe, expect, it } from 'vitest';
import { diffRows, errorLines, settingsStatus } from '../src/settings';

describe('errorLines', () => {
  it('writes the key, or (file) for an empty key', () => {
    expect(
      errorLines([
        { key: 'repositories.0.label', message: 'Required' },
        { key: '', message: 'Not valid YAML' },
      ]),
    ).toEqual(['repositories.0.label: Required', '(file): Not valid YAML']);
  });
});

describe('diffRows', () => {
  it('marks an added, a removed, and a same line', () => {
    expect(diffRows('a\nb\n', 'a\nc\n')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'remove', text: 'b' },
      { kind: 'add', text: 'c' },
    ]);
  });

  it('gives only same rows for no change', () => {
    expect(diffRows('a\nb\n', 'a\nb\n').every((r) => r.kind === 'same')).toBe(true);
  });
});

describe('settingsStatus', () => {
  it('maps the status', () => {
    expect(settingsStatus(200, { a: 1 })).toEqual({ kind: 'done', result: { a: 1 } });
    expect(settingsStatus(422, {})).toMatchObject({ kind: 'done' });
    expect(settingsStatus(409, { hash: 'h' })).toEqual({ kind: 'conflict', hash: 'h' });
    expect(settingsStatus(500, {})).toBeNull();
  });
});
