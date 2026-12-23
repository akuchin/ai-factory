import { describe, expect, it } from 'vitest';
import { scriptRef, splitBlocks } from '@ai-factory/shared';
import { agentLayer, buildPipeline, PipelineError, slugify, specPathFor, tryBuildPipeline } from '../src/pipeline/load';
import { DEFAULTS } from './helpers/defaults';
import { checkMermaid } from '../src/pipeline/mermaid';
import { PromptService } from '../src/prompts/service';
import type { PromptContext } from '../src/prompts/vars';

const prompts = await PromptService.create();
const buildPrompt = (c: PromptContext): string => prompts.render(c).text;

const files: Record<string, string> = { '.ai-factory/check.sh': 'cargo test\n', '.ai-factory/prepare.sh': 'npm ci\n' };
const opts = {
  layers: [agentLayer('simulated'), DEFAULTS.pipeline],
  agents: ['simulated', 'claude-code'],
  permittedAgents: ['simulated', 'claude-code'],
  readFile: async (p: string) => files[p] ?? null,
  source: '.ai-factory/pipeline.yaml@abc1234',
  grantedSecrets: ['akamai-edgerc', 'api-token'],
  limits: DEFAULTS.pipelineLimits,
};

describe('tryBuildPipeline', () => {
  it('gives the pipeline or the error text of a PipelineError', async () => {
    const bad = await tryBuildPipeline('version: [\n', opts);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/YAML/);
    const good = await tryBuildPipeline('version: 1\n', opts);
    expect(good.ok).toBe(true);
  });

  it('throws an error that is not a PipelineError', async () => {
    const read = async () => {
      throw new Error('disk');
    };
    await expect(
      tryBuildPipeline('version: 1\ncheck:\n  run: .ai-factory/x.sh\n', { ...opts, readFile: read }),
    ).rejects.toThrow('disk');
  });
});

describe('scripts of the pipeline', () => {
  const run = 'version: 1\ncheck:\n  run: .ai-factory/check.sh\nprepare:\n  run: make deps\n';

  it('a script of a file keeps the commit and a command keeps none', async () => {
    const p = await buildPipeline(run, { ...opts, sha: 'abc1234' });
    expect(p.check).toMatchObject({ source: '.ai-factory/check.sh', sha: 'abc1234' });
    expect(p.prepare?.source).toBe('command');
    expect(p.prepare).not.toHaveProperty('sha');
  });

  it('scriptRef joins the source and the commit', () => {
    expect(scriptRef({ source: '.ai-factory/check.sh', sha: 'abc1234' })).toBe('.ai-factory/check.sh@abc1234');
    expect(scriptRef({ source: '.ai-factory/check.sh' })).toBe('.ai-factory/check.sh');
  });
});

describe('protected folders and secret names in the pipeline file', () => {
  it.each(['.github/x.md', '.ai-factory/x.md'])('refuses the specPath %s', async (p) => {
    await expect(buildPipeline(`version: 1\nspecPath: ${p}\n`, opts)).rejects.toThrow(/must not change/);
  });

  it('accepts a specPath outside them', async () => {
    expect((await buildPipeline('version: 1\nspecPath: docs/specs/x.md\n', opts)).specPath).toBe('docs/specs/x.md');
  });

  it('refuses a bad secret name and accepts a good one', async () => {
    await expect(buildPipeline('version: 1\nsteps:\n  code:\n    secrets: [Bad_Name]\n', opts)).rejects.toThrow(
      /lowercase letters/,
    );
    await expect(
      buildPipeline('version: 1\nsteps:\n  code:\n    secrets: [akamai-edgerc]\n', opts),
    ).resolves.toBeDefined();
  });
});

describe('pipeline layers', () => {
  it('history is full by default and a layer sets shallow', async () => {
    expect((await buildPipeline('version: 1\n', opts)).history).toBe('full');
    expect((await buildPipeline('version: 1\nhistory: shallow\n', opts)).history).toBe('shallow');
    await expect(buildPipeline('version: 1\nhistory: some\n', opts)).rejects.toThrow();
  });

  it('withSelection is all by default and a layer sets spec', async () => {
    expect((await buildPipeline('version: 1\n', opts)).withSelection).toBe('all');
    expect((await buildPipeline('version: 1\nwithSelection: spec\n', opts)).withSelection).toBe('spec');
    await expect(buildPipeline('version: 1\nwithSelection: some\n', opts)).rejects.toThrow();
  });

  it('commitSpec is true by default, a layer sets it, and a string is refused', async () => {
    expect((await buildPipeline('version: 1\n', opts)).commitSpec).toBe(true);
    expect((await buildPipeline('version: 1\ncommitSpec: false\n', opts)).commitSpec).toBe(false);
    await expect(buildPipeline('version: 1\ncommitSpec: "no"\n', opts)).rejects.toThrow();
  });

  it('commitStorySpecs is false by default, a layer sets it, and a string is refused', async () => {
    expect((await buildPipeline('version: 1\n', opts)).epic?.commitStorySpecs).toBe(false);
    const on = await buildPipeline('version: 1\nepic:\n  commitStorySpecs: true\n', opts);
    expect(on.epic?.commitStorySpecs).toBe(true);
    await expect(buildPipeline('version: 1\nepic:\n  commitStorySpecs: "yes"\n', opts)).rejects.toThrow(
      /commitStorySpecs/,
    );
  });

  it('takes each key from the last layer that sets it', async () => {
    const factory = { specApproval: 'auto' as const, steps: { code: { maxMinutes: 90, maxCostUsd: 8 } } };
    const repo = { maxFixRounds: 1, steps: { code: { maxCostUsd: 4 } } };
    const p = await buildPipeline('version: 1\nsteps:\n  code:\n    maxMinutes: 20\n', {
      ...opts,
      layers: [...opts.layers, factory, repo],
    });
    expect(p.specApproval).toBe('auto');
    expect(p.maxFixRounds).toBe(1);
    expect(p.code).toMatchObject({ maxSeconds: 1200, maxCostUsd: 4, model: 'base' });
    expect(p.spec.maxSeconds).toBe(1800);
  });

  it('gives a check of a layer the time limit of a lower layer', async () => {
    const p = await buildPipeline('version: 1\ncheck:\n  run: make test\n', {
      ...opts,
      layers: [...opts.layers, { check: { maxMinutes: 2 } }],
    });
    expect(p.check).toMatchObject({ source: 'command', maxSeconds: 120 });
  });

  it('reads the time limit of a script in minutes, and the old name maxSeconds', async () => {
    const p = await buildPipeline('version: 1\ncheck:\n  run: make\n  maxMinutes: 2.5\n', opts);
    expect(p.check?.maxSeconds).toBe(150);
    const old = await buildPipeline('version: 1\nprepare:\n  run: npm ci\n  maxSeconds: 90\n', opts);
    expect(old.prepare?.maxSeconds).toBe(90);
    await expect(
      buildPipeline('version: 1\ncheck:\n  run: make\n  maxSeconds: 60\n  maxMinutes: 1\n', opts),
    ).rejects.toThrow(/not both/);
    await expect(buildPipeline('version: 1\nprepare:\n  run: x\n  maxSeconds: 7200\n', opts)).rejects.toThrow(
      PipelineError,
    );
  });

  it('refuses a value above pipelineLimits', async () => {
    const limits = {
      ...DEFAULTS.pipelineLimits,
      maxFixRounds: 4,
      steps: { ...DEFAULTS.pipelineLimits.steps, code: { maxMinutes: 90, maxCostUsd: 6 } },
    };
    const o = { ...opts, limits };
    expect((await buildPipeline('version: 1\nmaxFixRounds: 4\n', o)).maxFixRounds).toBe(4);
    await expect(buildPipeline('version: 1\nmaxFixRounds: 5\nsteps:\n  code:\n    maxCostUsd: 7\n', o)).rejects.toThrow(
      /maxFixRounds is 5 \(limit 4\), steps.code.maxCostUsd is 7 \(limit 6\)/,
    );
  });

  it('refuses a pipeline file with a check and no run', async () => {
    await expect(buildPipeline('version: 1\ncheck:\n  maxSeconds: 60\n', opts)).rejects.toThrow(PipelineError);
  });

  it('refuses a merge that has no value of a key', async () => {
    await expect(buildPipeline(null, { ...opts, layers: [agentLayer('simulated')] })).rejects.toThrow(
      /pipeline is not correct/,
    );
  });
});

describe('buildPipeline', () => {
  it('gives the default pipeline with no file', async () => {
    const p = await buildPipeline(null, opts);
    expect(p.source).toBe('default');
    expect(p.specApproval).toBe('manual');
    expect(p.questionTimeoutMinutes).toBe(180);
    expect(p.check).toBeNull();
    expect(p.prepare).toBeNull();
    expect(p.code.agent).toBe('simulated');
  });

  it('reads the settings, the step overrides, and the check script', async () => {
    const p = await buildPipeline(
      `version: 1
specApproval: auto
specPath: specs/{issue}.md
maxFixRounds: 2
check:
  run: .ai-factory/check.sh
  maxSeconds: 600
steps:
  code:
    agent: claude-code
    maxMinutes: 10
    extraInstructions: Use clippy.
`,
      opts,
    );
    expect(p.specApproval).toBe('auto');
    expect(p.specPath).toBe('specs/{issue}.md');
    expect(p.maxFixRounds).toBe(2);
    expect(p.code).toMatchObject({ agent: 'claude-code', maxSeconds: 600, extraInstructions: 'Use clippy.' });
    expect(p.spec.agent).toBe('simulated');
    expect(p.check).toEqual({ script: 'cargo test\n', source: '.ai-factory/check.sh', maxSeconds: 600 });
  });

  it('gives the model level strong to the spec step and base to the other steps', async () => {
    const p = await buildPipeline(null, opts);
    expect([p.spec.model, p.code.model, ...p.checks.map((c) => c.model)]).toEqual(['strong', 'base', 'base', 'base']);
    const o = await buildPipeline(
      'version: 1\nsteps:\n  review:\n    model: x-strong\n  qa:\n    model: light\n',
      opts,
    );
    expect(o.checks.map((c) => c.model)).toEqual(['x-strong', 'light']);
    expect(o.spec.model).toBe('strong');
    await expect(buildPipeline('version: 1\nsteps:\n  code:\n    model: opus\n', opts)).rejects.toThrow(PipelineError);
  });

  it('reads the prepare script with its default limit of 15 minutes', async () => {
    const p = await buildPipeline('version: 1\nprepare:\n  run: .ai-factory/prepare.sh\n', opts);
    expect(p.prepare).toEqual({ script: 'npm ci\n', source: '.ai-factory/prepare.sh', maxSeconds: 900 });
    const cmd = await buildPipeline('version: 1\nprepare:\n  run: uv sync --frozen\n  maxSeconds: 120\n', opts);
    expect(cmd.prepare).toMatchObject({ source: 'command', maxSeconds: 120 });
    expect(cmd.prepare?.script).toContain('uv sync --frozen');
    await expect(buildPipeline('version: 1\nprepare:\n  run: .ai-factory/none.sh\n', opts)).rejects.toThrow(
      /prepare script .* does not exist/,
    );
    await expect(buildPipeline('version: 1\nprepare:\n  run: x\n  maxSeconds: 7200\n', opts)).rejects.toThrow(
      PipelineError,
    );
  });

  it('tells the agent that the factory prepared the workspace', () => {
    const c = {
      role: 'code' as const,
      branch: 'factory/1',
      defaultBranch: 'main',
      round: 0,
      inputs: ['issue.md', 'spec.md'],
      specBase: null,
    };
    expect(buildPrompt({ ...c, inputs: [...c.inputs, 'prepare.sh'] })).toContain('/work/in/prepare.sh');
    expect(buildPrompt(c)).not.toContain('prepare.sh');
  });

  it('makes a script from a shell command', async () => {
    const p = await buildPipeline('version: 1\ncheck:\n  run: cargo test --workspace\n', opts);
    expect(p.check?.source).toBe('command');
    expect(p.check?.script).toContain('cargo test --workspace');
  });

  it('reads epic.planApproval, with the default from factory.defaults.yaml', async () => {
    expect((await buildPipeline('version: 1\n', opts)).epic?.planApproval).toBe('questions');
    const auto = await buildPipeline('version: 1\nepic:\n  planApproval: auto\n', opts);
    expect(auto.epic?.planApproval).toBe('auto');
    await expect(buildPipeline('version: 1\nepic:\n  planApproval: other\n', opts)).rejects.toThrow(/planApproval/);
  });

  it('reads the "questions" mode and its timeout', async () => {
    const p = await buildPipeline('version: 1\nspecApproval: questions\nquestionTimeoutMinutes: 60\n', opts);
    expect(p.specApproval).toBe('questions');
    expect(p.questionTimeoutMinutes).toBe(60);
    const forever = await buildPipeline('version: 1\nquestionTimeoutMinutes: 0\n', opts);
    expect(forever.questionTimeoutMinutes).toBe(0);
    await expect(buildPipeline('version: 1\nquestionTimeoutMinutes: -1\n', opts)).rejects.toThrow(PipelineError);
    await expect(buildPipeline('version: 1\nspecApproval: maybe\n', opts)).rejects.toThrow(PipelineError);
  });

  it('reads the limits of the PR rounds', async () => {
    const base = await buildPipeline(null, opts);
    expect([base.maxPrRounds, base.prClosedDays]).toEqual([3, 14]);
    const p = await buildPipeline('version: 1\nmaxPrRounds: 1\nprClosedDays: 30\n', opts);
    expect([p.maxPrRounds, p.prClosedDays]).toEqual([1, 30]);
    await expect(buildPipeline('version: 1\nprClosedDays: 0\n', opts)).rejects.toThrow(PipelineError);
    await expect(buildPipeline('version: 1\nmaxPrRounds: 11\n', opts)).rejects.toThrow(PipelineError);
  });

  it('reads the limit of the conflict rounds', async () => {
    expect((await buildPipeline(null, opts)).maxConflictRounds).toBe(2);
    expect((await buildPipeline('version: 1\nmaxConflictRounds: 4\n', opts)).maxConflictRounds).toBe(4);
    await expect(buildPipeline('version: 1\nmaxConflictRounds: 6\n', opts)).rejects.toThrow(PipelineError);
    await expect(buildPipeline('version: 1\nmaxConflictRounds: -1\n', opts)).rejects.toThrow(PipelineError);
    const o = { ...opts, limits: { ...DEFAULTS.pipelineLimits, maxConflictRounds: 1 } };
    await expect(buildPipeline('version: 1\nmaxConflictRounds: 2\n', o)).rejects.toThrow(
      /maxConflictRounds is 2 \(limit 1\)/,
    );
  });

  it('R1/R3: reads prConflict with the default "button", and it is not a limit', async () => {
    expect((await buildPipeline(null, opts)).prConflict).toBe('button');
    expect((await buildPipeline('version: 1\nprConflict: auto\n', opts)).prConflict).toBe('auto');
    await expect(buildPipeline('version: 1\nprConflict: always\n', opts)).rejects.toThrow(PipelineError);
    expect(DEFAULTS.pipelineLimits).not.toHaveProperty('prConflict');
  });

  it('gives a light triage step, reads its settings, and gives it no secrets', async () => {
    const base = await buildPipeline(null, opts);
    expect(base.triage).toMatchObject({ role: 'triage', model: 'light', maxSeconds: 600, maxCostUsd: 0.5 });
    const p = await buildPipeline('version: 1\nsteps:\n  triage:\n    model: base\n    maxMinutes: 5\n', opts);
    expect(p.triage).toMatchObject({ model: 'base', maxSeconds: 300 });
    await expect(buildPipeline('version: 1\nsteps:\n  triage:\n    secrets: [akamai-edgerc]\n', opts)).rejects.toThrow(
      /triage gets no secrets/,
    );
  });

  it('refuses a file that is not correct', async () => {
    await expect(buildPipeline('version: 2\n', opts)).rejects.toThrow(PipelineError);
    await expect(buildPipeline('version: 1\nunknown: 1\n', opts)).rejects.toThrow(/unknown/);
    await expect(buildPipeline('version: 1\nsteps:\n  code:\n    agent: nope\n', opts)).rejects.toThrow(/agent "nope"/);
    await expect(buildPipeline('version: 1\ncheck:\n  run: .ai-factory/missing.sh\n', opts)).rejects.toThrow(
      /does not exist/,
    );
    await expect(buildPipeline('version: 1\nspecPath: .ai-factory/specs/x.md\n', opts)).rejects.toThrow(
      /must not change/,
    );
    await expect(buildPipeline('version: [\n', opts)).rejects.toThrow(/YAML/);
  });

  it('gives a step only the secrets that the environment grants, and none to the spec step', async () => {
    const p = await buildPipeline(
      'version: 1\nsteps:\n  code:\n    secrets: [akamai-edgerc, api-token]\n  qa:\n    secrets: [akamai-edgerc]\n',
      opts,
    );
    expect(p.code.secrets).toEqual(['akamai-edgerc', 'api-token']);
    expect(p.checks.find((c) => c.role === 'qa')?.secrets).toEqual(['akamai-edgerc']);
    expect(p.checks.find((c) => c.role === 'review')?.secrets).toBeUndefined();
    await expect(buildPipeline('version: 1\nsteps:\n  spec:\n    secrets: [akamai-edgerc]\n', opts)).rejects.toThrow(
      /spec gets no secrets/,
    );
    await expect(buildPipeline('version: 1\nsteps:\n  code:\n    secrets: [other]\n', opts)).rejects.toThrow(
      /secrets other, but the environment/,
    );
    await expect(
      buildPipeline('version: 1\nsteps:\n  code:\n    secrets: [api-token, api-token]\n', opts),
    ).rejects.toThrow(/two times/);
  });

  it('tells the agent the paths of the secrets, not the values', () => {
    const c = {
      role: 'code' as const,
      branch: 'factory/1',
      defaultBranch: 'main',
      round: 0,
      inputs: ['issue.md', 'spec.md'],
      specBase: null,
    };
    expect(buildPrompt({ ...c, secrets: ['/home/agent/.edgerc', '$API_TOKEN'] })).toContain(
      'Project secrets: /home/agent/.edgerc, $API_TOKEN.',
    );
    expect(buildPrompt(c)).not.toContain('Project secrets');
  });
});

describe('spec path', () => {
  it('makes a short ASCII slug', () => {
    expect(slugify('Parse an empty input: «edge» case!')).toBe('parse-an-empty-input-edge-case');
    expect(slugify('Полностью кириллица')).toBe('task');
    expect(slugify('[sim] Stage 3: spec review with a broken diagram')).toBe('sim-stage-3-spec-review-with-a-broken');
    expect(specPathFor('docs/specs/{issue}-{slug}.md', 14, 'Add Hello')).toBe('docs/specs/14-add-hello.md');
  });
});

describe('splitBlocks', () => {
  const spec = `# Title

Text of the goal.

1. **R1** first
2. **R2** second
   - nested

\`\`\`mermaid
graph TD
  A-->B
\`\`\`

| a | b |
|---|---|
| 1 | 2 |
`;

  it('gives one block for each heading, paragraph, list item, diagram, and table', () => {
    const blocks = splitBlocks(spec);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'list_item', 'list_item', 'mermaid', 'table']);
    expect(blocks[3]!.text).toBe('2. **R2** second\n   - nested');
  });

  it('keeps the hash of a block that did not change', () => {
    const a = splitBlocks(spec);
    const b = splitBlocks(spec.replace('Text of the goal.', 'New goal.'));
    expect(a[0]!.hash).toBe(b[0]!.hash);
    expect(a[1]!.hash).not.toBe(b[1]!.hash);
    expect(a[2]!.id).toBe(b[2]!.id);
  });
});

describe('checkMermaid', () => {
  it('finds the diagram that is not correct and its block', async () => {
    const text = '# T\n\n```mermaid\ngraph TD\n  A-->B\n```\n\n```mermaid\nsequenceDiagram\n  A->>B hi\n```\n';
    const errors = await checkMermaid(text);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.index).toBe(2);
    expect(errors[0]!.blockId).toBe(splitBlocks(text)[2]!.id);
  }, 30_000);

  it('gives no errors for a text with no diagrams', async () => {
    expect(await checkMermaid('# No diagrams\n')).toEqual([]);
  });
});

describe('buildPrompt', () => {
  const base = {
    branch: 'factory/1',
    defaultBranch: 'main',
    round: 0,
    inputs: ['issue.md', 'spec.md', 'check.sh'],
    specBase: null,
  };

  it('keeps the contract when the project replaces the role text', () => {
    const p = buildPrompt({
      ...base,
      role: 'code',
      instructions: 'Project role text.',
      extraInstructions: 'Use clippy.',
    });
    expect(p).toContain('Project role text.');
    expect(p).not.toContain('Your role: developer.');
    expect(p).toContain('/work/out/result.json');
    expect(p).toContain('run: /work/in/check.sh');
    expect(p.trim().endsWith('Use clippy.')).toBe(true);
  });

  it('asks the spec agent for replies and a Mermaid check', () => {
    const p = buildPrompt({
      ...base,
      role: 'spec',
      inputs: ['issue.md', 'comments.json', 'spec-base.txt'],
      specBase: { old: 'a'.repeat(40), current: 'b'.repeat(40) },
    });
    expect(p).toContain('/work/out/replies.json');
    expect(p).toContain('mermaid-check /work/out/spec.md');
    expect(p).toContain('git diff aaaaaaaaaaaa origin/main');
  });
});

describe('mcp of a step', () => {
  const servers = [
    { name: 'figma', readOnly: true, tools: ['get'] },
    { name: 'write', tools: ['put'] },
    { name: 'open', readOnly: true },
  ];
  const withMcp = (yaml: string) => buildPipeline(`version: 1\nsteps:\n${yaml}`, { ...opts, mcpServers: servers });

  it('keeps the list of a step, also an empty list, and leaves it unset otherwise', async () => {
    const p = await withMcp('  code: { mcp: [write] }\n  review: { mcp: [] }\n  spec: { mcp: [figma] }\n');
    expect(p.code.mcp).toEqual(['write']);
    expect(p.checks[0]?.mcp).toEqual([]);
    expect(p.spec.mcp).toEqual(['figma']);
    expect(p.checks[1]?.mcp).toBeUndefined();
  });

  it('accepts a read-only server with no tools for spec', async () => {
    const p = await withMcp('  spec: { mcp: [open] }\n');
    expect(p.spec.mcp).toEqual(['open']);
  });

  it('rejects an unknown server and a server that is not read-only for spec, plan, and triage', async () => {
    await expect(withMcp('  code: { mcp: [nope] }\n')).rejects.toThrow(/step code lists the MCP server "nope"/);
    for (const step of ['spec', 'plan', 'triage'])
      await expect(withMcp(`  ${step}: { mcp: [write] }\n`)).rejects.toThrow(/needs "readOnly: true"\.(?!.*tools)/);
  });
});
