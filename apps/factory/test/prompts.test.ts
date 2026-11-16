import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkTemplate, PromptService } from '../src/prompts/service';
import { FilePromptSource, parseTemplateFile, PromptError, type PromptSource } from '../src/prompts/source';
import { type PromptContext, varsTable } from '../src/prompts/vars';

/**
 * The full prompt text of each role in the main cases. A change of a prompt file changes a snapshot.
 * Examine the snapshot diff, then update the snapshots with "vitest run -u".
 */
const prompts = await PromptService.create();
const render = async (c: PromptContext): Promise<string> => prompts.render(c).text;

const base: Omit<PromptContext, 'role'> = {
  branch: 'factory/7-add-login',
  defaultBranch: 'main',
  round: 0,
  hasSpec: false,
  hasNotes: false,
  hasFindings: false,
  comments: 0,
  hasProblem: false,
  specBase: null,
  hasInstruction: false,
  hasCheck: false,
};

const withRepos = [
  { repo: 'acme/api', path: 'api', defaultBranch: 'main' },
  { repo: 'acme/web', path: 'web', defaultBranch: 'develop' },
];

const cases: Record<string, PromptContext> = {
  'spec first run': { ...base, role: 'spec' },
  'spec next version': {
    ...base,
    role: 'spec',
    hasSpec: true,
    hasNotes: true,
    comments: 3,
    hasProblem: true,
    specBase: { old: 'a'.repeat(40), current: 'b'.repeat(40) },
    hasPrepare: true,
  },
  'spec with repositories and rules': {
    ...base,
    role: 'spec',
    with: withRepos,
    extraInstructions: '  Write the spec in Simplified Technical English.\n',
  },
  'code first run': { ...base, role: 'code', hasSpec: true, hasCheck: true, hasPrepare: true },
  'code fix round': {
    ...base,
    role: 'code',
    round: 2,
    hasSpec: true,
    hasNotes: true,
    hasFindings: true,
    hasInstruction: true,
    secrets: ['/home/agent/.edgerc', '$API_TOKEN'],
  },
  'code with repositories and project role text': {
    ...base,
    role: 'code',
    hasSpec: true,
    hasCheck: true,
    with: withRepos,
    instructions: 'Your role: careful developer.\n\nUse small commits.',
    extraInstructions: 'Use clippy.',
  },
  'review': { ...base, role: 'review', hasSpec: true },
  'review with repositories': { ...base, role: 'review', hasSpec: true, with: withRepos, extraInstructions: 'Check the docs.' },
  'qa': { ...base, role: 'qa', hasSpec: true, hasPrepare: true },
  'qa with repositories': { ...base, role: 'qa', hasSpec: true, with: withRepos },
};

describe('prompt snapshots', () => {
  for (const [name, c] of Object.entries(cases)) {
    it(name, async () => {
      expect(await render(c)).toMatchSnapshot();
    });
  }
});

const tpl = (id: string, text: string) => parseTemplateFile(id, `{{! A test template. }}\n${text}`);

describe('prompt templates', () => {
  it('refuses a variable that is not in the catalog', () => {
    expect(() => checkTemplate(tpl('notes', 'On {{branchName}}.'))).toThrow(/"branchName" is not in the catalog/);
  });

  it('accepts the fields of a list item only in the section of the list', () => {
    expect(() => checkTemplate(tpl('with', '{{#with}}{{path}} {{repo}}{{/with}}'))).not.toThrow();
    expect(() => checkTemplate(tpl('with', '{{path}}'))).toThrow(/"path" is not in the catalog/);
  });

  it('keeps the partials and the project text in "run"', () => {
    expect(() => checkTemplate(tpl('notes', '{{> common}}'))).toThrow(/only "run" can use a partial/);
    expect(() => checkTemplate(tpl('run', '{{> secrets}}'))).toThrow(/partial "secrets" is not known/);
    expect(() => checkTemplate(tpl('role/code', '{{{roleText}}}'))).toThrow(/only "run" can use "roleText"/);
    expect(() => checkTemplate(tpl('notes', '{{=<% %>=}}'))).toThrow(/delimiters/);
  });

  it('needs a description comment at the start of the file', () => {
    expect(() => parseTemplateFile('notes', 'Text.')).toThrow(/must start with a comment/);
    expect(() => parseTemplateFile('notes', '{{!   }}\nText.')).toThrow(PromptError);
    expect(parseTemplateFile('notes', '{{! Two\n    lines. }}\nText.').description).toBe('Two lines.');
  });

  it('does not escape HTML characters', () => {
    const p = prompts.render({ ...base, role: 'code', branch: 'factory/7-"a"&<b>' }).text;
    expect(p).toContain('You are on the branch factory/7-"a"&<b>.');
    expect(p).toContain('{"outcome": "succeeded"');
  });

  it('does not render the project text as a template', () => {
    const p = prompts.render({ ...base, role: 'code', instructions: 'Role {{branch}}.', extraInstructions: 'Rule {{> common}}.' }).text;
    expect(p).toContain('Role {{branch}}.');
    expect(p).toContain('Rule {{> common}}.');
  });

  it('gives the ID and the version of each template', () => {
    const r = prompts.render({ ...base, role: 'review' });
    expect(r.templates.some((t) => t.startsWith('contract/check@'))).toBe(true);
    expect(r.templates.some((t) => t.startsWith('role/review@'))).toBe(true);
    expect(r.templates.every((t) => /^[a-z/]+@[0-9a-f]{12}$/.test(t))).toBe(true);
    const own = prompts.render({ ...base, role: 'review', instructions: 'Own role.' });
    expect(own.templates.some((t) => t.startsWith('role/'))).toBe(false);
  });

  it('takes the role files from a separate source', async () => {
    const files = new FilePromptSource();
    const roles: PromptSource = {
      get: async (id) => (id === 'role/qa' ? tpl('role/qa', 'Remote QA role on {{branch}}.') : files.get(id)),
    };
    const s = await PromptService.create({ factory: files, roles });
    const p = s.render({ ...base, role: 'qa' }).text;
    expect(p).toContain('Remote QA role on factory/7-add-login.');
    expect(p).toContain('/work/out/findings.json');
  });

  it('stops the start if a source gives a wrong template', async () => {
    const files = new FilePromptSource();
    const roles: PromptSource = { get: async (id) => (id === 'role/qa' ? tpl('role/qa', '{{nope}}') : files.get(id)) };
    await expect(PromptService.create({ factory: files, roles })).rejects.toThrow(/"nope" is not in the catalog/);
  });

  it('has the same table of variables in docs/PROMPTS.md', () => {
    const doc = readFileSync(new URL('../../../docs/PROMPTS.md', import.meta.url), 'utf8');
    expect(doc).toContain(varsTable());
  });
});
