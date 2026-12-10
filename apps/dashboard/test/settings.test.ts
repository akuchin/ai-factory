import { describe, expect, it } from 'vitest';
import { diffRows, errorLines, patchRows, settingsStatus } from '../src/settings';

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
    expect(settingsStatus(409, { error: 'Read only.', readOnly: true })).toEqual({
      kind: 'error',
      message: 'Read only.',
    });
    expect(settingsStatus(500, {})).toBeNull();
  });
});

describe('patchRows', () => {
  it('skips the header and gives the lines of a patch', () => {
    const patch = 'Index: f\n====\n--- f\tcurrent\n+++ f\tnew\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n';
    expect(patchRows(patch)).toEqual([
      { kind: 'same', text: '@@ -1,2 +1,2 @@' },
      { kind: 'same', text: 'a' },
      { kind: 'remove', text: 'b' },
      { kind: 'add', text: 'c' },
    ]);
  });
});
