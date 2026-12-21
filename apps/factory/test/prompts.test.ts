import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AGENT_OUTPUTS, SCRIPT_OUTPUTS } from '../src/agent/contract';
import { agentInputs, inputBundle } from '../src/agent/inputs';
import type { AgentInput, RepositoryInput, SpecAgentInput } from '../src/agent/types';
import { checkTemplate, parseTemplate, PromptService } from '../src/prompts/service';
import { FilePromptSource, promptFile, type PromptSource } from '../src/prompts/source';
import { type PromptContext, varsTable } from '../src/prompts/vars';

const prompts = await PromptService.create();
const render = (c: PromptContext): string => prompts.render(c).text;

const base: Omit<PromptContext, 'role'> = {
  branch: 'factory/7-add-login',
  defaultBranch: 'main',
  round: 0,
  inputs: ['issue.md'],
  specBase: null,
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
    inputs: ['issue.md', 'spec.md', 'notes.md', 'comments.json', 'problem.md', 'spec-base.txt', 'prepare.sh'],
    specBase: { old: 'a'.repeat(40), current: 'b'.repeat(40) },
  },
  'spec with repositories and rules': {
    ...base,
    role: 'spec',
    with: withRepos,
    extraInstructions: '  Write the spec in Simplified Technical English.\n',
  },
  'code first run': { ...base, role: 'code', inputs: ['issue.md', 'spec.md', 'check.sh', 'prepare.sh'] },
  'code fix round': {
    ...base,
    role: 'code',
    round: 2,
    inputs: ['issue.md', 'spec.md', 'notes.md', 'findings.json', 'instruction.md'],
    secrets: ['/home/agent/.edgerc', '$API_TOKEN'],
  },
  'code with repositories and project role text': {
    ...base,
    role: 'code',
    inputs: ['issue.md', 'spec.md', 'check.sh'],
    with: withRepos,
    instructions: 'Your role: careful developer.\n\nUse small commits.',
    extraInstructions: 'Use clippy.',
  },
  review: { ...base, role: 'review', inputs: ['issue.md', 'spec.md'] },
  'review with repositories': {
    ...base,
    role: 'review',
    inputs: ['issue.md', 'spec.md'],
    with: withRepos,
    extraInstructions: 'Check the docs.',
  },
  qa: { ...base, role: 'qa', inputs: ['issue.md', 'spec.md', 'prepare.sh'] },
  'qa with repositories': { ...base, role: 'qa', inputs: ['issue.md', 'spec.md'], with: withRepos },
  'qa with the tests of the PR review': { ...base, role: 'qa', inputs: ['issue.md', 'spec.md', 'pr-tests.json'] },
  triage: { ...base, role: 'triage', inputs: ['issue.md', 'spec.md', 'notes.md', 'pr-review.json'] },
  'spec for the PR review': { ...base, role: 'spec', inputs: ['issue.md', 'spec.md', 'pr-review.json'] },
  'code with the PR review': { ...base, role: 'code', inputs: ['issue.md', 'spec.md', 'pr-review.json'] },
  'code conflict round': {
    ...base,
    role: 'code',
    inputs: ['issue.md', 'spec.md', 'instruction.md', 'check.sh'],
    mergeBase: true,
    extraInstructions: 'Before each commit, merge origin/master.',
  },
};

describe('prompt snapshots', () => {
  for (const [name, c] of Object.entries(cases)) {
    it(name, () => {
      expect(render(c)).toMatchSnapshot();
    });
  }
});

describe('the merge conflict rules', () => {
  const triageRules = ['never "spec"', 'git merge-tree --write-tree HEAD origin/main'];
  const codeRules = ['git merge origin/main', 'Never rebase'];
  const ownRole = 'Your role: our own reviewer.';

  it('has the shallow history block only with a shallow root', () => {
    const c = cases['code first run']!;
    expect(render(c)).not.toContain('history is shallow');
    const shallow = render({ ...c, shallowRoot: 'abc1234' });
    expect(shallow).toContain('history is shallow: it starts at the commit abc1234');
    expect(shallow).toContain('git fetch --unshallow');
  });

  it('has no "conflict" in the definition of the kind "spec"', () => {
    const specLines = render(cases.triage!)
      .split('\n')
      .filter((l) => l.trimStart().startsWith('- "spec":'));
    expect(specLines).toHaveLength(1);
    for (const l of specLines) expect(l).not.toMatch(/conflict/i);
  });

  it('gives the triage the rule with the base branch of the task', () => {
    const p = render(cases.triage!);
    for (const r of triageRules) expect(p).toContain(r);
    expect(render({ ...cases.triage!, defaultBranch: 'develop' })).toContain(
      'git merge-tree --write-tree HEAD origin/develop',
    );
  });

  it('R6: tells the triage to use "sync" of pr-review.json and keeps the merge-tree rule for no "sync"', () => {
    const p = render(cases.triage!);
    expect(p).toContain('If /work/in/pr-review.json has "sync"');
    expect(p).toContain('do not run git merge-tree. "conflict" gives the kind\n  "code"');
    expect(p).toContain('With no "sync", for a remark that asks to resolve a merge conflict, run:');
  });

  it('gives the merge method to the code step only with a PR review or in a conflict round', () => {
    const pr = render(cases['code with the PR review']!);
    for (const r of codeRules) expect(pr).toContain(r);
    const round = render(cases['code conflict round']!);
    for (const r of codeRules) expect(round).toContain(r);
    const first = render(cases['code first run']!);
    for (const r of codeRules) expect(first).not.toContain(r);
  });

  it('names the base branch in the conflict round rule, which has priority over the project rules', () => {
    const p = render({ ...cases['code conflict round']!, defaultBranch: 'factory/epic-39' });
    expect(p).toContain('First run "git merge origin/factory/epic-39". This rule has priority over the project rules');
    expect(p.indexOf('This is a conflict round')).toBeLessThan(p.indexOf('Project rules:'));
  });

  it('tells each code run to merge no branch other than the base branch', () => {
    for (const name of ['code first run', 'code fix round', 'code with the PR review', 'code conflict round']) {
      expect(render({ ...cases[name]!, defaultBranch: 'develop' })).toContain(
        'Merge only origin/develop into the branch. Do not merge another branch, also when a project rule tells you to,',
      );
    }
  });

  it('keeps the rules when the project has its own role text', () => {
    const triage = render({ ...cases.triage!, instructions: ownRole });
    expect(triage).toContain(ownRole);
    for (const r of triageRules) expect(triage).toContain(r);
    const code = render({ ...cases['code with the PR review']!, instructions: ownRole });
    expect(code).toContain(ownRole);
    for (const r of codeRules) expect(code).toContain(r);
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

  it('lists only the input files of the run, with the text of the role', () => {
    const spec = render({ ...base, role: 'spec', inputs: ['issue.md', 'spec.md'] });
    expect(spec).toContain('- /work/in/spec.md: the last spec version.');
    expect(spec).not.toContain('notes.md: the notes');
    expect(render({ ...base, role: 'code', inputs: ['issue.md', 'spec.md'] })).toContain(
      '- /work/in/spec.md: the approved spec.',
    );
    expect(() => render({ ...base, role: 'code', inputs: ['issue.md', 'unknown.txt'] })).toThrow(
      /no text for these files in \/work\/in: unknown.txt/,
    );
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
      problem: 'P.',
      specBase: { old: 'a'.repeat(40), current: 'b'.repeat(40) },
      instruction: 'I.',
      check: { script: 'true' },
      prepare: { script: 'true', source: 'command', maxSeconds: 60 },
    } as unknown as AgentInput;
    const inputs = agentInputs(inputBundle(input, repo));
    expect(inputs).toHaveLength(10);
    for (const role of ['spec', 'code', 'review', 'qa', 'triage'] as const) {
      expect(() => render({ ...base, role, inputs, specBase: (input as SpecAgentInput).specBase })).not.toThrow();
    }
  });

  describe('the output files', () => {
    const full = (role: PromptContext['role']): string =>
      render({
        ...base,
        role,
        round: 1,
        inputs: ['issue.md', 'spec.md', 'comments.json', 'check.sh', 'pr-review.json'],
        specBase: null,
        selectsRepos: true,
        asksRepos: true,
        missingWith: [{ repo: 'acme/api', path: 'api', description: null }],
      });

    for (const role of ['spec', 'code', 'review', 'qa', 'triage'] as const) {
      it(`names each output file of the ${role} step in its prompt`, () => {
        const p = full(role);
        for (const name of AGENT_OUTPUTS[role]) expect(p, `/work/out/${name}`).toContain(`/work/out/${name}`);
      });
    }

    it('has each file in /work/out that the code reads in the table', () => {
      const known = new Set([...Object.values(AGENT_OUTPUTS).flat(), ...SCRIPT_OUTPUTS]);
      const read = new Set<string>();
      const temporal = new URL('../src/temporal/', import.meta.url);
      const files = [
        new URL('../src/agent/container-agent.ts', import.meta.url),
        new URL('../src/agent/contract.ts', import.meta.url),
        ...readdirSync(temporal)
          .filter((f) => f.endsWith('.ts'))
          .map((f) => new URL(f, temporal)),
      ];
      for (const file of files) {
        const code = readFileSync(file, 'utf8');
        for (const m of code.matchAll(/\['out\/([\w.-]+)'\]/g)) read.add(m[1]!);
      }
      expect(read.size).toBeGreaterThan(5);
      expect([...read].filter((name) => !known.has(name))).toEqual([]);
    });
  });

  describe('the repository selection', () => {
    const repos = [
      { repo: 'acme/api', path: 'api', defaultBranch: 'main', description: 'The REST API' },
      { repo: 'acme/web', path: 'web', defaultBranch: 'main', description: null },
    ];

    it('asks for out/repos.json and shows the descriptions only with "spec"', () => {
      for (const role of ['spec', 'plan'] as const) {
        const on = render({ ...base, role, with: repos, selectsRepos: true });
        expect(on).toContain(role === 'spec' ? '/work/out/repos.json' : '"repos": optional');
        expect(on).toContain('/work/repo/api: acme/api. The base branch is origin/main. The REST API');
        expect(on).toContain('/work/repo/web: acme/web. The base branch is origin/main.\n');
        const off = render({ ...base, role, with: repos });
        expect(off).not.toContain('repos.json');
        expect(off).not.toContain('"repos"');
      }
    });

    it('tells the plan agent to write questions.json', () => {
      const p = render({ ...base, role: 'plan', round: 1, inputs: ['issue.md'], specBase: null });
      expect(AGENT_OUTPUTS.plan).toContain('questions.json');
      expect(p).toContain('/work/out/questions.json');
      expect(p).toContain('"recommended": 0');
    });

    it('tells about needs_repos only with asksRepos', () => {
      const missing = [{ repo: 'acme/docs', path: 'docs', description: 'The guides' }];
      const on = render({ ...base, role: 'code', with: repos, asksRepos: true, missingWith: missing });
      expect(on).toContain('- docs: acme/docs. The guides');
      expect(on).toContain('"needs_repos"');
      expect(on).toContain('/work/out/repos.json');
      for (const off of [
        render({ ...base, role: 'code', with: repos }),
        render({ ...base, role: 'spec', with: repos, selectsRepos: true }),
      ])
        expect(off).not.toContain('needs_repos');
    });

    it('lists the repositories with no selection text for the "all" setting', () => {
      const text = render({ ...base, role: 'spec', with: repos.map(({ description: _d, ...r }) => r) });
      expect(text).toContain('/work/repo/api: acme/api. The base branch is origin/main.\n');
      expect(text).not.toContain('repos.json');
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
