// Validates .ai-factory/pipeline.yaml of a target folder with the schema and the defaults of this factory.
// Usage: apps/factory/node_modules/.bin/tsx .agents/skills/ai-factory-setup/scripts/validate.ts <target-folder>
// Set FACTORY_AGENT=copilot-cli for a repository with this agent. The default is claude-code.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_IDS, DEFAULTS_PATH } from '../../../../apps/factory/src/config';
import { agentLayer, tryBuildPipeline } from '../../../../apps/factory/src/pipeline/load';
import type { PipelineLayer, PipelineLimits } from '../../../../apps/factory/src/pipeline/schema';

const factoryPkg = fileURLToPath(new URL('../../../../apps/factory/package.json', import.meta.url));
const { parse } = createRequire(factoryPkg)('yaml') as { parse: (t: string) => Record<string, unknown> | null };

const target = resolve(process.argv[2] ?? '.');
const pipelinePath = join(target, '.ai-factory', 'pipeline.yaml');
if (!existsSync(pipelinePath)) {
  console.error(`No file: ${pipelinePath}`);
  process.exit(1);
}
const text = readFileSync(pipelinePath, 'utf8');
const defaults = (parse(readFileSync(DEFAULTS_PATH, 'utf8')) ?? {}) as {
  pipeline: PipelineLayer;
  pipelineLimits: PipelineLimits;
};
const raw = (parse(text) ?? {}) as { steps?: Record<string, { secrets?: string[] } | null> };
const askedSecrets = Object.values(raw.steps ?? {}).flatMap((s) => s?.secrets ?? []);

const result = await tryBuildPipeline(text, {
  layers: [agentLayer(process.env.FACTORY_AGENT ?? 'claude-code'), defaults.pipeline],
  agents: [...AGENT_IDS],
  readFile: async (p) => {
    const f = join(target, p);
    return existsSync(f) ? readFileSync(f, 'utf8') : null;
  },
  source: '.ai-factory/pipeline.yaml',
  grantedSecrets: askedSecrets,
  limits: defaults.pipelineLimits,
});

if (!result.ok) {
  console.error(result.error);
  process.exit(1);
}

const warnings: string[] = [];
for (const kind of ['check', 'prepare'] as const) {
  const s = result.pipeline[kind];
  if (!s || s.source === 'command') continue;
  if (!(statSync(join(target, s.source)).mode & 0o111)) {
    warnings.push(`${s.source} is not executable: run chmod +x and commit the mode.`);
  }
  if (!s.script.startsWith('#!')) warnings.push(`${s.source} has no #! line: the factory runs it with sh (dash).`);
}
if (askedSecrets.length) {
  warnings.push(
    `The steps ask for the secrets ${askedSecrets.join(', ')}: factory.yaml must grant them in the environment of the repository.`,
  );
}

const p = result.pipeline;
console.log('pipeline.yaml is correct.');
console.log(
  `specApproval: ${p.specApproval}, maxFixRounds: ${p.maxFixRounds}, history: ${p.history}, commitSpec: ${p.commitSpec}`,
);
console.log(`check: ${p.check ? `${p.check.source} (${p.check.maxSeconds / 60} min)` : 'none'}`);
console.log(`prepare: ${p.prepare ? `${p.prepare.source} (${p.prepare.maxSeconds / 60} min)` : 'none'}`);
for (const s of [p.spec, p.code, ...p.checks, p.triage]) {
  if (!s) continue;
  const extra = s.extraInstructions ? `, extraInstructions ${s.extraInstructions.length} chars` : '';
  console.log(`  ${s.name}: ${s.agent}, ${s.model}, ${s.maxSeconds / 60} min, $${s.maxCostUsd}${extra}`);
}
for (const w of warnings) console.log(`WARNING: ${w}`);
