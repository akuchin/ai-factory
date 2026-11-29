import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  hoverText,
  keyCompletions,
  pathAt,
  schemaDiagnostics,
  subSchema,
  valueCompletions,
  type Schema,
  type Validator,
} from '../src/yaml-schema';

const schema: Schema = {
  type: 'object',
  properties: {
    publicUrl: { type: 'string', description: 'The address of the browser.' },
    agent: { type: 'string', enum: ['simulated', 'claude-code'], description: 'The agent.' },
    pipeline: {
      type: 'object',
      description: 'The pipeline.',
      properties: { specApproval: { enum: ['manual', 'auto'] }, commitSpec: { type: 'boolean' } },
      additionalProperties: false,
    },
    repositories: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          repo: { type: 'string', pattern: '^[a-z]+/[a-z]+$', description: 'Use owner/name.' },
          label: { type: 'string', description: 'The label.' },
          authors: { enum: ['trusted', 'any'], description: 'Who may start a task.' },
          access: { type: 'object', properties: { viewers: { type: 'array' } } },
        },
        required: ['repo'],
        additionalProperties: false,
      },
    },
    providers: {
      type: 'array',
      items: {
        oneOf: [
          { type: 'object', properties: { flow: { const: 'code' } }, required: ['flow'] },
          { type: 'object', properties: { flow: { const: 'id-token' } }, required: ['flow'] },
        ],
      },
    },
    map: { type: 'object', additionalProperties: { type: 'object', properties: { image: { type: 'string' } } } },
  },
};
const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema) as unknown as Validator;
const at = (text: string) => text.indexOf('|');
const cut = (text: string) => text.replace('|', '');

describe('pathAt', () => {
  it('gives the path of a nested map', () => {
    const t = 'pipeline:\n  specApproval: auto\n  |';
    expect(pathAt(cut(t), at(t))).toEqual(['pipeline']);
  });
  it('gives the path of a list item', () => {
    const t = 'repositories:\n  - repo: a/b\n    |';
    expect(pathAt(cut(t), at(t))).toEqual(['repositories', 0]);
    const t2 = 'repositories:\n- repo: a/b\n  la|';
    expect(pathAt(cut(t2), at(t2))).toEqual(['repositories', 0]);
    const t3 = 'repositories:\n  - |';
    expect(pathAt(cut(t3), at(t3))).toEqual(['repositories', 0]);
  });
  it('works on an incomplete last line and goes back to the top', () => {
    const t = 'pipeline:\n  specApproval: auto\nag|';
    expect(pathAt(cut(t), at(t))).toEqual([]);
  });
  it('gives no path in a flow map', () => {
    const t = 'pipeline: { spec|';
    expect(pathAt(cut(t), at(t))).toBeNull();
  });
});

describe('subSchema', () => {
  it('follows properties, items, and additionalProperties', () => {
    expect(subSchema(schema, ['repositories', 0, 'label'])?.description).toBe('The label.');
    expect(subSchema(schema, ['map', 'x', 'image'])).toEqual({ type: 'string' });
    expect(subSchema(schema, ['nope'])).toBeUndefined();
  });
});

describe('keyCompletions', () => {
  it('proposes the missing keys with the description', () => {
    const t = 'repositories:\n  - repo: a/b\n    |';
    const r = keyCompletions(schema, cut(t), at(t))!;
    expect(r.options.map((o) => o.label)).toEqual(['label', 'authors', 'access']);
    expect(r.options[0]).toEqual({ label: 'label', apply: 'label: ', info: 'The label.' });
  });
  it('uses the typed word as the start', () => {
    const t = 'pipeline:\n  spec|';
    const r = keyCompletions(schema, cut(t), at(t))!;
    expect(r.from).toBe(t.indexOf('spec'));
    expect(r.options.map((o) => o.label)).toEqual(['specApproval', 'commitSpec']);
  });
  it('proposes the top-level keys that the file does not have', () => {
    const t = 'agent: simulated\n|';
    expect(keyCompletions(schema, cut(t), at(t))!.options.map((o) => o.label)).not.toContain('agent');
  });
  it('gives nothing after a key', () => {
    const t = 'agent: sim|';
    expect(keyCompletions(schema, cut(t), at(t))).toBeNull();
  });
});

describe('valueCompletions', () => {
  it('gives the enum values', () => {
    const t = 'repositories:\n  - authors: |';
    expect(valueCompletions(schema, cut(t), at(t))!.options.map((o) => o.label)).toEqual(['trusted', 'any']);
  });
  it('gives true and false for a boolean', () => {
    const t = 'pipeline:\n  commitSpec: t|';
    const r = valueCompletions(schema, cut(t), at(t))!;
    expect(r.options.map((o) => o.label)).toEqual(['true', 'false']);
    expect(r.from).toBe(t.indexOf('t|'));
  });
  it('gives nothing for a string', () => {
    const t = 'publicUrl: |';
    expect(valueCompletions(schema, cut(t), at(t))).toBeNull();
  });
});

describe('hoverText', () => {
  it('gives the description and the enum values', () => {
    const t = 'repositories:\n  - repo: a/b\n    auth|ors: any';
    expect(hoverText(schema, cut(t), at(t))?.text).toBe('Who may start a task.\nValues: trusted, any');
    const t2 = 'pub|licUrl: x';
    expect(hoverText(schema, cut(t2), at(t2))?.text).toBe('The address of the browser.');
  });
  it('gives no text for an unknown key or a value', () => {
    const t = 'unk|nown: 1';
    expect(hoverText(schema, cut(t), at(t))).toBeNull();
    const t2 = 'publicUrl: ht|tp';
    expect(hoverText(schema, cut(t2), at(t2))).toBeNull();
  });
});

describe('schemaDiagnostics', () => {
  const run = (text: string) => schemaDiagnostics(validate, text);
  const slice = (text: string, d: { from: number; to: number }) => text.slice(d.from, d.to);

  it('gives nothing for a valid text', () => {
    expect(run('agent: claude-code\nrepositories:\n  - repo: a/b\n')).toEqual([]);
    expect(run('unknownTop: 1\n')).toEqual([]);
  });
  it('marks an unknown key at the key', () => {
    const text = 'repositories:\n  - repo: a/b\n    wrong: 1\n';
    const [d, ...more] = run(text);
    expect(more).toEqual([]);
    expect(slice(text, d!)).toBe('wrong');
    expect(d!.message).toBe('unknown key `wrong`');
  });
  it('marks a wrong enum value on its line', () => {
    const text = 'agent: other\n';
    const [d, ...more] = run(text);
    expect(more).toEqual([]);
    expect(slice(text, d!)).toBe('other');
    expect(d!.message).toBe('use one of: simulated, claude-code');
  });
  it('writes a missing key at the item', () => {
    const text = 'repositories:\n  - label: x\n';
    const [d] = run(text);
    expect(d!.message).toBe('add the key `repo`');
    expect(text.slice(0, d!.from)).toBe('repositories:\n  - ');
  });
  it('writes the description for a pattern and a type', () => {
    expect(run('repositories:\n  - repo: AB\n')[0]!.message).toBe('Use owner/name.');
    expect(run('publicUrl: 5\n')[0]!.message).toBe('use a string');
  });
  it('gives one diagnostic for a oneOf value', () => {
    const text = 'providers:\n  - flow: other\n';
    const list = run(text);
    expect(list).toHaveLength(1);
    expect(list[0]!.from).toBe(text.indexOf('flow'));
  });
  it('joins two errors on the same node', () => {
    const list = run('agent: 5\n');
    expect(list).toHaveLength(1);
    expect(list[0]!.message.split('\n')).toEqual(['use a string', 'use one of: simulated, claude-code']);
  });
  it('gives one diagnostic for a YAML syntax error', () => {
    const list = run('agent: [a\nb: : :\n');
    expect(list).toHaveLength(1);
    expect(list[0]!.message.length).toBeGreaterThan(0);
  });
});
