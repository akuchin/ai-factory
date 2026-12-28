import { readFileSync } from 'node:fs';
import { FINDING_SEVERITIES, RUN_OUTCOMES, TRIAGE_KINDS } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { AGENT_OUTPUTS, REPO_ASKING_ROLES, ROLE_CONTRACTS } from '../src/agent/contract';
import { agentInputs, inputBundle } from '../src/agent/inputs';
import type { AgentInput, RepositoryInput } from '../src/agent/types';
import { checkTemplate, parseTemplate, PromptService } from '../src/prompts/service';
import { FilePromptSource, promptFile, type PromptSource } from '../src/prompts/source';
import { type PromptContext, varsTable } from '../src/prompts/vars';

const prompts = await PromptService.create();
const render = (c: PromptContext): string => prompts.render(c).text;

const base: Omit<PromptContext, 'role'> = {
  branch: 'factory/7-add-login',
  defaultBranch: 'develop',
  round: 0,
  inputs: ['issue.md', 'spec.md'],
  specBase: null,
};
const ROLES = ['spec', 'code', 'review', 'qa', 'triage', 'plan'] as const;
type Role = (typeof ROLES)[number];

const withRepos = [
  { repo: 'acme/api', path: 'api', defaultBranch: 'main', description: 'The REST API' },
  { repo: 'acme/web', path: 'web', defaultBranch: 'trunk', description: null },
];
const inputs = (...names: string[]) => ({ inputs: [...base.inputs, ...names] });
const isInputLine = (line: string) => /^- \/work\/in\/[\w.-]+: /.test(line);

function addedText(role: Role, change: Partial<PromptContext>): { off: string; added: string } {
  const off = render({ ...base, role });
  const known = new Set(off.split('\n'));
  const lines = render({ ...base, role, ...change }).split('\n');
  return { off, added: lines.filter((l) => !known.has(l) && !isInputLine(l)).join('\n') };
}

describe('the conditional parts of a prompt', () => {
  const conditions: [name: string, role: Role, change: Partial<PromptContext>, markers: string[]][] = [
    ['a check', 'code', inputs('check.sh'), ['/work/in/check.sh']],
    ['a fix round', 'code', { round: 2, ...inputs('findings.json') }, ['2', '/work/in/findings.json']],
    [
      'a PR review',
      'code',
      inputs('pr-review.json'),
      ['/work/in/pr-review.json', '/work/out/replies.json', '"kind"', '"earlier"', 'git merge origin/develop'],
    ],
    [
      'a conflict round',
      'code',
      { mergeBase: true, ...inputs('instruction.md') },
      ['git merge origin/develop', '/work/in/instruction.md'],
    ],
    ['failed CI checks', 'code', inputs('ci-failures.md'), ['/work/in/ci-failures.md']],
    ['failed CI checks', 'triage', inputs('ci-failures.md'), ['/work/in/ci-failures.md', '"code"']],
    ['a commit prefix', 'code', { commitPrefix: 'PROJ-7' }, ['PROJ-7']],
    ['a shallow history', 'code', { shallowRoot: 'abc1234' }, ['abc1234', 'git fetch --unshallow']],
    [
      'a missing repository',
      'code',
      { asksRepos: true, missingWith: [{ repo: 'acme/docs', path: 'docs', description: 'The guides' }] },
      ['docs: acme/docs', 'The guides', '/work/out/repos.json', '"needs_repos"'],
    ],
    [
      'project secrets',
      'code',
      { secrets: ['/home/agent/.edgerc', '$API_TOKEN'] },
      ['/home/agent/.edgerc, $API_TOKEN'],
    ],
    [
      'MCP servers',
      'code',
      {
        mcp: [
          { name: 'figma', tools: ['get_file', 'get_node'] },
          { name: 'jira', tools: null },
        ],
      },
      ['figma (get_file, get_node)', 'jira (all tools)'],
    ],
    [
      'more repositories',
      'code',
      { with: withRepos },
      ['/work/repo/api: acme/api', 'origin/main', 'The REST API', '/work/repo/web: acme/web', 'origin/trunk'],
    ],
    ['review comments', 'spec', inputs('comments.json'), ['/work/out/replies.json']],
    ['a PR review', 'spec', inputs('pr-review.json'), ['/work/in/pr-review.json']],
    [
      'a moved base branch',
      'spec',
      { specBase: { old: 'a'.repeat(40), current: 'b'.repeat(40) } },
      [`git diff ${'a'.repeat(12)} origin/develop`],
    ],
    ['the selection of repositories', 'spec', { selectsRepos: true }, ['/work/out/repos.json']],
    ['tests of the PR review', 'qa', inputs('pr-tests.json'), ['/work/in/pr-tests.json', '"blocking"']],
    ['review comments', 'plan', inputs('comments.json'), ['/work/out/replies.json']],
    [
      'a moved base branch',
      'plan',
      { specBase: { old: 'a'.repeat(40), current: 'b'.repeat(40) } },
      [`git diff ${'a'.repeat(12)} origin/develop`],
    ],
    ['the selection of repositories', 'plan', { selectsRepos: true }, ['"repos"']],
    ['a split check', 'plan', { splitCheck: true }, []],
  ];

  it.each(conditions)('%s adds its part to the %s prompt', (_name, role, change, markers) => {
    const { off, added } = addedText(role, change);
    expect(added.trim()).not.toBe('');
    for (const m of markers) expect(added).toContain(m);
    for (const m of markers.filter((x) => x.startsWith('/work/')))
      expect(off.split('\n').filter((l) => !isInputLine(l) && l.includes(m))).toEqual([]);
  });

  it.each(['spec', 'code', 'review', 'qa'] as const)(
    'the contract of the %s step has its own rule for more repositories',
    async (role) => {
      const files = new FilePromptSource();
      const factory: PromptSource = {
        get: async (id) =>
          id === 'with' ? promptFile(id, '---\ndescription: Stub.\nvars: []\n---\nrepository list') : files.get(id),
      };
      const stubbed = await PromptService.create({ factory, roles: files });
      const lines = (c: Partial<PromptContext>) => stubbed.render({ ...base, role, ...c }).text.split('\n');
      const off = lines({});
      const added = lines({ with: withRepos }).filter((l) => l.trim() && !off.includes(l));
      expect(added).toContain('repository list');
      expect(added.length).toBeGreaterThan(1);
    },
  );
});

describe('the fixed values of a prompt', () => {
  it.each([
    ['code', ['origin/develop']],
    ['review', ['git diff origin/develop...HEAD']],
    ['qa', ['git diff origin/develop...HEAD']],
    ['triage', ['git diff origin/develop...HEAD', 'git merge-tree --write-tree HEAD origin/develop', 'sync.result']],
  ] as const)('names the task branch and the base branch in the %s prompt', (role, markers) => {
    const p = render({ ...base, role });
    expect(p).toContain(base.branch);
    for (const m of markers) expect(p).toContain(m);
  });

  it('names each value that the factory accepts in a result file', () => {
    for (const k of TRIAGE_KINDS) expect(render({ ...base, role: 'triage' })).toContain(`"${k}"`);
    for (const role of ['review', 'qa'] as const)
      for (const s of FINDING_SEVERITIES) expect(render({ ...base, role })).toContain(`"${s}"`);
    const p = render({ ...base, role: 'code', asksRepos: true });
    for (const o of RUN_OUTCOMES.filter((x) => x !== 'cancelled')) expect(p).toContain(`"${o}"`);
  });

  it('puts the rules of the project, with no spaces around them, after the conflict rule of the factory', () => {
    const p = render({ ...base, role: 'code', mergeBase: true, extraInstructions: '  merge origin/other\n' });
    expect(p.endsWith('\nmerge origin/other')).toBe(true);
    expect(p.indexOf('git merge origin/develop')).toBeLessThan(p.indexOf('merge origin/other'));
  });

  it.each(['code', 'qa'] as const)('tells the %s step about screenshots only when they are on', (role) => {
    const own = { ...base, role, instructions: 'Own role.', ...inputs() };
    expect(render({ ...own, screenshots: true })).toContain('/work/out/screenshots/');
    expect(render({ ...own, screenshots: false })).not.toContain('/work/out/screenshots/');
  });

  it('keeps the rules for mockups when the project has its own role text', () => {
    const p = render({ ...base, role: 'review', instructions: 'Own role.', ...inputs('attachments/') });
    expect(p).toContain('pixel-exact');
  });

  it('keeps the contract when the project has its own role text', () => {
    const own = { ...base, instructions: 'Your role: our own reviewer.' };
    const triage = render({ ...own, role: 'triage' });
    expect(triage).toContain(own.instructions);
    expect(triage).toContain('git merge-tree');
    const code = render({ ...own, role: 'code', ...inputs('pr-review.json') });
    expect(code).toContain(own.instructions);
    expect(code).toContain('git merge origin/develop');
  });
});

const check = (text: string) => () => checkTemplate('test', text);
const template = (vars: string[], text: string) =>
  promptFile('notes', `---\ndescription: A test template.\nvars: [${vars.join(', ')}]\n---\n${text}`);

describe('prompt templates', () => {
  it('refuses a variable that is not in the catalog', () => {
    expect(check('On {{branchName}}.')).toThrow(/"branchName" is not in the catalog/);
  });

  it('accepts the fields of a list item only in the section of the list', () => {
    expect(check('{{#with}}{{path}} {{repo}}{{/with}}')).not.toThrow();
    expect(check('{{path}}')).toThrow(/"path" is not in the catalog/);
  });

  it('accepts only flat templates', () => {
    expect(check('{{#hasCheck}}\nRun the check.\n{{/hasCheck}}')).not.toThrow();
    expect(check('{{#hasWith}}{{#isQa}}x{{/isQa}}{{/hasWith}}')).toThrow(/do not put the section "isQa" in a section/);
    expect(check('{{#hasWith}}{{#with}}{{path}}{{/with}}{{/hasWith}}')).toThrow(/in a section/);
    expect(check('{{^hasCheck}}x{{/hasCheck}}')).toThrow(/inverted section/);
    expect(check('{{> common}}')).toThrow(/do not use a partial/);
    expect(check('{{=<% %>=}}')).toThrow(/delimiters/);
  });

  it('needs a front matter with a description and the used variables', () => {
    expect(parseTemplate(template(['branch', 'with'], 'On {{branch}}.\n{{#with}}{{path}}{{/with}}')).vars).toEqual([
      'branch',
      'with',
    ]);
    expect(() => parseTemplate(promptFile('notes', 'Text.'))).toThrow(/start the file with a front matter/);
    expect(() => parseTemplate(promptFile('notes', '---\nvars: []\n---\nText.'))).toThrow(/description/);
    expect(() => parseTemplate(template([], 'On {{branch}}.'))).toThrow(/add these names to "vars".*branch/);
    expect(() => parseTemplate(template(['branch', 'round'], 'On {{branch}}.'))).toThrow(
      /does not use these names.*round/,
    );
  });

  it('does not escape HTML characters', () => {
    const p = render({ ...base, role: 'code', branch: 'factory/7-"a"&<b>' });
    expect(p).toContain('You are on the branch factory/7-"a"&<b>.');
    expect(p).toContain('{"outcome": "succeeded"');
  });

  it('does not render the project text as a template', () => {
    const p = render({
      ...base,
      role: 'code',
      instructions: 'Role {{branch}}.',
      extraInstructions: 'Rule {{> common}}.',
    });
    expect(p).toContain('Role {{branch}}.');
    expect(p.endsWith('Project rules:\nRule {{> common}}.')).toBe(true);
  });

  it('gives the ID and the version of each file', () => {
    const r = prompts.render({ ...base, role: 'review' });
    expect(r.templates.map((t) => t.split('@')[0])).toEqual(['common', 'role/review', 'inputs', 'contract/check']);
    expect(r.templates.every((t) => /^[a-z/]+@[0-9a-f]{12}$/.test(t))).toBe(true);
    const own = prompts.render({ ...base, role: 'review', instructions: 'Own role.' });
    expect(own.templates.some((t) => t.startsWith('role/'))).toBe(false);
  });

  it('lists only the input files of the run, and refuses a file with no text', () => {
    const listed = (role: Role) =>
      render({ ...base, role })
        .split('\n')
        .filter(isInputLine);
    expect(listed('code').map((l) => l.split(':')[0])).toEqual(['- /work/in/issue.md', '- /work/in/spec.md']);
    expect(listed('spec')[1]).not.toBe(listed('code')[1]);
    expect(() => render({ ...base, role: 'code', inputs: ['issue.md', 'unknown.txt'] })).toThrow(
      /no text for these files in \/work\/in: unknown.txt/,
    );
  });

  it('has a text for each input of the onboarding run', () => {
    const inputs = agentInputs(
      inputBundle(
        {
          step: { role: 'onboarding' },
          findings: [],
          spec: null,
          onboarding: { proposal: { files: {}, report: '' }, feedback: { errors: ['x'] } },
        } as unknown as AgentInput,
        { bundle: new Uint8Array(), with: [] } as unknown as RepositoryInput,
      ),
    );
    expect(inputs).toEqual(['proposal.json', 'smoke-report.json']);
    expect(render({ ...base, role: 'onboarding', inputs })).toContain('/work/out/ai-factory/check.sh');
  });

  it('has a text for each file that the Claude Code agent gives to the agent', () => {
    const repo = {
      bundle: new Uint8Array(),
      defaultBranch: 'main',
      baseSha: 'a',
      branch: 'factory/1',
      branchTip: null,
      with: [
        {
          repo: 'acme/api',
          path: 'api',
          defaultBranch: 'main',
          baseSha: 'b',
          branchTip: null,
          bundle: new Uint8Array(),
        },
      ],
    } as unknown as RepositoryInput;
    const input = {
      issue: { repo: 'acme/app', number: 1, title: 'T', body: '', url: '', comments: [], readAt: '' },
      spec: 'Spec.',
      checkpoint: new Uint8Array([1]),
      findings: [{ severity: 'blocking', title: 'x' }],
      comments: [{ id: 1, blockText: '', body: 'c', author: 'a' }],
      prReview: { reviews: [], comments: [] },
      prTests: [{ id: 1 }],
      ciFailures: 'F.',
      epic: { story: 'a' },
      problem: 'P.',
      specBase: { old: 'a'.repeat(40), current: 'b'.repeat(40) },
      instruction: 'I.',
      check: { script: 'true' },
      prepare: { script: 'true', source: 'command', maxSeconds: 60 },
    } as unknown as AgentInput;
    const names = agentInputs(inputBundle(input, repo));
    for (const role of ROLES) {
      const p = render({ ...base, role, inputs: names, specBase: input.specBase ?? null });
      for (const name of names) expect(p).toContain(`- /work/in/${name}: `);
    }
  });

  describe('the output files', () => {
    const full = (role: Role): string =>
      render({
        ...base,
        role,
        round: 1,
        inputs: ['issue.md', 'spec.md', 'comments.json', 'check.sh', 'pr-review.json'],
        selectsRepos: true,
        asksRepos: REPO_ASKING_ROLES.includes(role),
        missingWith: [{ repo: 'acme/api', path: 'api', description: null }],
        screenshots: true,
      });
    const all = [...new Set(Object.values(AGENT_OUTPUTS).flat())];

    it.each(ROLES)('names the output files of the %s step in its prompt, and no other output file', (role) => {
      const p = full(role);
      expect(all.filter((name) => p.includes(`/work/out/${name}`)).sort()).toEqual([...AGENT_OUTPUTS[role]].sort());
    });

    it.each(ROLES)('declares each file that the contract of the %s step reads', (role) => {
      const read = new Set<string>();
      const out = new Proxy<Record<string, Uint8Array>>(
        {},
        {
          get: (_t, key) => {
            read.add(String(key));
            return new TextEncoder().encode('[]');
          },
        },
      );
      ROLE_CONTRACTS[role].read(out, {
        emit: () => {},
        maxStories: 5,
        withPaths: ['api'],
        withSelection: 'spec',
      } as never);
      const declared = AGENT_OUTPUTS[role].map((name) => `out/${name}`);
      expect([...read].filter((name) => !declared.includes(name))).toEqual([]);
    });
  });

  it('takes the role files from a separate source', async () => {
    const files = new FilePromptSource();
    const roles: PromptSource = {
      get: async (id) =>
        id === 'role/qa'
          ? promptFile(id, '---\ndescription: Remote.\nvars: [branch]\n---\nRemote QA role on {{branch}}.')
          : files.get(id),
    };
    const s = await PromptService.create({ factory: files, roles });
    const p = s.render({ ...base, role: 'qa' }).text;
    expect(p).toContain('Remote QA role on factory/7-add-login.');
    expect(p).toContain('/work/out/findings.json');
  });

  it('stops the start if a source gives a wrong template', async () => {
    const files = new FilePromptSource();
    const roles: PromptSource = {
      get: async (id) =>
        id === 'role/qa' ? promptFile(id, '---\ndescription: Remote.\nvars: []\n---\n{{nope}}') : files.get(id),
    };
    await expect(PromptService.create({ factory: files, roles })).rejects.toThrow(/"nope" is not in the catalog/);
  });

  it('has the same table of variables in docs/PROMPTS.md', () => {
    const doc = readFileSync(new URL('../../../docs/PROMPTS.md', import.meta.url), 'utf8');
    expect(doc).toContain(varsTable());
  });
});
