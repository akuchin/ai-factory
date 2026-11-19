import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';

// A setting of a developer command, not of the factory: it matches the label of the local test factory.
const DEFAULT_LABEL = 'factory-dev';
const CATALOG = fileURLToPath(new URL('../sim-scenarios.yaml', import.meta.url));

export const USAGE = 'Usage: pnpm sim:seed --repo <owner/repo> [--label <label>] [--dry-run] [scenario...]';

const ScenarioSchema = z
  .object({
    name: z.string().min(1),
    title: z.string().min(1),
    description: z.string().min(1),
    sim: z.string().trim().min(1),
  })
  .strict();
const CatalogSchema = z.object({ scenarios: z.array(ScenarioSchema).min(1) }).strict();

export type Scenario = z.infer<typeof ScenarioSchema>;
export interface Issue {
  title: string;
  label: string;
  body: string;
}
export interface Args {
  repo: string;
  label: string;
  dryRun: boolean;
  names: string[];
}

export function parseArgs(argv: string[]): Args {
  let repo: string | undefined;
  let label = DEFAULT_LABEL;
  let dryRun = false;
  const names: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === '--') continue;
    if (a === '--dry-run') dryRun = true;
    else if (a === '--repo' || a === '--label') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value.\n${USAGE}`);
      if (a === '--repo') repo = v;
      else label = v;
    } else if (a.startsWith('-')) throw new Error(`Unknown option: ${a}\n${USAGE}`);
    else names.push(a);
  }
  if (!repo) throw new Error(`--repo is required.\n${USAGE}`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`--repo must have the form owner/repo: ${repo}`);
  return { repo, label, dryRun, names };
}

export function loadScenarios(path: string = CATALOG): Scenario[] {
  const raw = parse(readFileSync(path, 'utf8'));
  const result = CatalogSchema.safeParse(raw);
  if (!result.success) {
    const list: unknown[] = Array.isArray((raw as { scenarios?: unknown } | null)?.scenarios)
      ? (raw as { scenarios: unknown[] }).scenarios
      : [];
    const issue = result.error.issues[0];
    const index = issue?.path[0] === 'scenarios' ? issue.path[1] : undefined;
    const name = typeof index === 'number' ? (list[index] as { name?: unknown } | undefined)?.name : undefined;
    const where = typeof name === 'string' ? ` (scenario ${name})` : '';
    throw new Error(
      `The catalog ${path} is not valid${where}: ${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  const seen = new Set<string>();
  for (const s of result.data.scenarios) {
    if (seen.has(s.name)) throw new Error(`The catalog ${path} has a duplicate scenario name: ${s.name}`);
    seen.add(s.name);
  }
  return result.data.scenarios;
}

export function selectScenarios(all: Scenario[], names: string[]): Scenario[] {
  if (names.length === 0) return all;
  const unknown = names.filter((n) => !all.some((s) => s.name === n));
  if (unknown.length > 0) {
    throw new Error(`Unknown scenario: ${unknown.join(', ')}. Known scenarios: ${all.map((s) => s.name).join(', ')}`);
  }
  return names.map((n) => all.find((s) => s.name === n) as Scenario);
}

export function buildIssue(scenario: Scenario, label: string): Issue {
  return {
    title: `sim: ${scenario.title}`,
    label,
    body: `${scenario.description}\n\n\`\`\`sim\n${scenario.sim.trimEnd()}\n\`\`\`\n`,
  };
}

export function formatIssue(issue: Issue): string {
  return `--- ${issue.title}\nlabel: ${issue.label}\n${issue.body}`;
}

export function main(argv: string[]): void {
  try {
    const args = parseArgs(argv);
    const issues = selectScenarios(loadScenarios(), args.names).map((s) => buildIssue(s, args.label));
    for (const issue of issues) {
      if (args.dryRun) {
        console.log(formatIssue(issue));
        continue;
      }
      const url = execFileSync(
        'gh',
        ['issue', 'create', '--repo', args.repo, '--title', issue.title, '--label', issue.label, '--body-file', '-'],
        {
          input: issue.body,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      console.log(url.trim());
    }
  } catch (e) {
    const err = e as Error & { stderr?: string };
    console.error(err.stderr?.trim() || err.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
