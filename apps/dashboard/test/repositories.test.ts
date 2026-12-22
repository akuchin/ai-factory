import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  appendItems,
  bootstrapState,
  environmentButton,
  buildItem,
  combinedPatch,
  emptyForm,
  factoryFacts,
  formFromItem,
  importActions,
  importPlan,
  itemsFor,
  itemToYaml,
  labelShown,
  schemaEnum,
  yamlToItem,
} from '../src/repositories';

const FILE = `
github:
  write: true
  apps:
    main: { appIdEnv: A, privateKeyEnv: K }
environments:
  rust: { image: x }
defaults:
  repository:
    label: factory
    authors: trusted
repositories:
  - repo: o/a
    app: main
`;

describe('factoryFacts', () => {
  it('reads the apps, write, environments, defaults, and items', () => {
    expect(factoryFacts(FILE)).toEqual({
      apps: ['main'],
      write: true,
      environments: ['rust'],
      defaults: { label: 'factory', authors: 'trusted' },
      items: [{ repo: 'o/a', app: 'main' }],
    });
  });

  it('gives empty values for a wrong text', () => {
    const empty = { apps: [], write: false, environments: [], defaults: {}, items: [] };
    expect(factoryFacts('a: [')).toEqual(empty);
    expect(factoryFacts('- 1')).toEqual(empty);
  });
});

describe('buildItem', () => {
  const defaults = { label: 'factory', authors: 'trusted' };

  it('leaves out empty fields and fields equal to the default', () => {
    expect(buildItem({ ...emptyForm(), label: 'factory', authors: 'trusted', agent: 'claude-code' }, defaults)).toEqual(
      {
        agent: 'claude-code',
      },
    );
  });

  it('writes access only for a list that is not empty', () => {
    expect(buildItem({ ...emptyForm(), viewers: ['a'] }, {})).toEqual({ access: { viewers: ['a'] } });
    expect(buildItem({ ...emptyForm(), approvers: ['b'] }, {})).toEqual({ access: { approvers: ['b'] } });
    expect(buildItem(emptyForm(), {}, { access: { viewers: ['a'] } })).toEqual({});
  });

  it('keeps the keys that the form does not know', () => {
    const base = { pipeline: { x: 1 }, label: 'old' };
    expect(buildItem({ ...emptyForm(), runsOn: ['l'] }, {}, base)).toEqual({ pipeline: { x: 1 }, runsOn: ['l'] });
  });
});

describe('itemsFor', () => {
  it('makes one item for each repository with the same fields', () => {
    expect(itemsFor(['o/a', 'o/b'], { app: 'main' }, { label: 'x', repo: 'ignored' })).toEqual([
      { repo: 'o/a', app: 'main', label: 'x' },
      { repo: 'o/b', app: 'main', label: 'x' },
    ]);
  });

  it('uses the token variable', () => {
    expect(itemsFor(['o/a'], { tokenEnv: 'T' }, {})).toEqual([{ repo: 'o/a', tokenEnv: 'T' }]);
  });
});

describe('form and YAML sync', () => {
  it('keeps the advanced keys in a round trip', () => {
    const item = { label: 'x', runsOn: ['a'], with: { k: 1 }, pipeline: { steps: [] } };
    const parsed = yamlToItem(itemToYaml(item));
    expect(parsed).toEqual({ ok: true, item });
    const form = formFromItem(item);
    expect(form).toMatchObject({ label: 'x', runsOn: ['a'] });
    expect(buildItem(form, {}, item)).toEqual(item);
  });

  it('keeps the tools and env of an environment in the map form', () => {
    const item = { environment: { name: 'rust', tools: { node: '24' }, env: { A: 'b' } } };
    const form = formFromItem(item);
    expect(form.environment).toBe('rust');
    expect(buildItem({ ...form, environment: 'java' }, {}, item)).toEqual({
      environment: { name: 'java', tools: { node: '24' }, env: { A: 'b' } },
    });
    expect(buildItem({ ...form, environment: '' }, {}, item)).toEqual({});
  });

  it('refuses a text that is not a map', () => {
    expect(yamlToItem('- a')).toMatchObject({ ok: false });
    expect(yamlToItem('a: [')).toMatchObject({ ok: false });
    expect(yamlToItem('  ')).toEqual({ ok: true, item: {} });
  });
});

describe('import', () => {
  const rows = [
    { repo: 'o/new', state: 'new' as const },
    { repo: 'o/changed', state: 'changed' as const },
    { repo: 'o/same', state: 'identical' as const },
    { repo: 'o/bad', state: 'error' as const },
  ];

  it('gives the default and the permitted actions', () => {
    const a = importActions(rows);
    expect(a['o/new']).toEqual({ action: 'add', allowed: ['add', 'skip'], editable: true });
    expect(a['o/changed']).toEqual({ action: 'replace', allowed: ['replace', 'skip'], editable: true });
    expect(a['o/same']).toEqual({ action: 'skip', allowed: ['skip'], editable: false });
    expect(a['o/bad']).toEqual({ action: 'skip', allowed: ['skip'], editable: false });
  });

  const text = `repositories:
  - repo: o/new
    label: n
  - repo: o/changed
    label: c
  - repo: o/same
`;

  it('builds the add and replace lists and leaves out the skipped rows', () => {
    expect(importPlan(text, { 'o/new': 'add', 'o/changed': 'replace', 'o/same': 'skip' })).toEqual({
      add: [{ repo: 'o/new', label: 'n' }],
      replace: [{ repo: 'o/changed', label: 'c' }],
    });
    expect(importPlan(text, { 'o/new': 'skip', 'o/changed': 'skip' })).toEqual({ add: [], replace: [] });
  });

  it('reads a text with one repository', () => {
    expect(importPlan('repo: o/x\nlabel: y\n', { 'o/x': 'add' }).add).toEqual([{ repo: 'o/x', label: 'y' }]);
  });
});

describe('bootstrapState and labelShown', () => {
  const check = (id: 'config_folder' | 'label_exists', status: 'ok' | 'fail') => ({
    id,
    title: '',
    status,
    detail: '',
  });

  it('hides the button when config_folder does not fail', () => {
    expect(bootstrapState([check('config_folder', 'ok')], true).shown).toBe(false);
    expect(bootstrapState([], true).shown).toBe(false);
  });

  it('disables the button when write is false', () => {
    expect(bootstrapState([check('config_folder', 'fail')], false)).toEqual({
      shown: true,
      enabled: false,
      reason: 'github.write is false',
    });
    expect(bootstrapState([check('config_folder', 'fail')], true)).toEqual({
      shown: true,
      enabled: true,
      reason: null,
    });
  });

  it('shows the label button only with a label check', () => {
    expect(labelShown([check('label_exists', 'fail')])).toBe(true);
    expect(labelShown([check('config_folder', 'fail')])).toBe(false);
  });
});

describe('schemaEnum and appendItems', () => {
  it('reads the enum of a property', () => {
    expect(schemaEnum({ properties: { agent: { enum: ['a', 'b'] } } }, 'agent')).toEqual(['a', 'b']);
    expect(schemaEnum(null, 'agent')).toEqual([]);
  });

  it('adds items and keeps the comments', () => {
    const text = '# top\nrepositories:\n  - repo: o/a # keep\n';
    const out = appendItems(text, [{ repo: 'o/b', label: 'x' }]);
    expect(out).toContain('# top');
    expect(out).toContain('# keep');
    expect(factoryFacts(out).items.map((i) => i.repo)).toEqual(['o/a', 'o/b']);
  });

  it('makes a patch of two texts', () => {
    expect(combinedPatch('a\n', 'b\n')).toContain('-a\n+b');
  });
});

describe('environmentButton', () => {
  it('shows the button only for an admin', () => {
    expect(environmentButton(null, true).shown).toBe(true);
    expect(environmentButton(null, false).shown).toBe(false);
  });
  it('turns the button off and changes the label while a run is running', () => {
    expect(environmentButton({ state: 'running' }, true)).toMatchObject({
      disabled: true,
      label: 'Checking environment…',
    });
    expect(environmentButton({ state: 'passed' }, true)).toMatchObject({ disabled: false, label: 'Check environment' });
  });
});

describe('EnvironmentCheck.vue', () => {
  const source = readFileSync(new URL('../src/components/repositories/EnvironmentCheck.vue', import.meta.url), 'utf8');
  it('shows the steps, the log tail, the findings, and the not found lines', () => {
    for (const part of ['s.exitCode', 's.seconds', 's.tail', 's.findings', 'report.notFound']) {
      expect(source).toContain(part);
    }
  });
});
