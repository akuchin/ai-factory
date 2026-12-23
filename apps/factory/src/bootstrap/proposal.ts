import { parse } from 'yaml';
import { z } from 'zod';
import type { OnboardingNote, Pipeline } from '@ai-factory/shared';
import type { FileBundle } from '../runner/types';

const DIR = 'out/ai-factory/';
const REPORT = 'out/report.json';
export const MAX_FILE_BYTES = 64 * 1024;
const NAMES = ['pipeline.yaml', 'check.sh', 'prepare.sh'];
const NECESSARY = ['pipeline.yaml', 'check.sh'];

const Note = z.object({ title: z.string().min(1), detail: z.string() });
const AgentReport = z.object({ problems: z.array(Note), decisions: z.array(Note) });

export interface Proposal {
  files: Record<string, string>;
  report: string;
  problems: OnboardingNote[];
  decisions: OnboardingNote[];
  errors: string[];
}

export interface ProposalChecks {
  redact: (text: string) => string;
  build: (
    text: string,
    readProposed: (path: string) => string | undefined,
  ) => Promise<{ ok: true; pipeline: Pipeline } | { ok: false; error: string }>;
}

function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function yamlOf(text: string): unknown {
  try {
    return parse(text);
  } catch {
    return null;
  }
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function readProposal(out: FileBundle, checks: ProposalChecks): Promise<Proposal> {
  const errors: string[] = [];
  const files: Record<string, string> = {};
  const read = (path: string, label: string): string | null => {
    const bytes = out[path];
    if (!bytes) return null;
    if (bytes.length > MAX_FILE_BYTES) {
      errors.push(`${label} is larger than 64 KiB.`);
      return null;
    }
    const text = textOf(bytes);
    if (text === null) {
      errors.push(`${label} is not UTF-8 text.`);
      return null;
    }
    const safe = checks.redact(text);
    if (safe !== text) errors.push(`${label} contains a value of a secret. Remove it.`);
    return safe;
  };

  for (const path of Object.keys(out).filter((p) => p.startsWith(DIR))) {
    const name = path.slice(DIR.length);
    if (!NAMES.includes(name)) {
      errors.push(`out/ai-factory/ contains a file that is not permitted: ${checks.redact(name)}.`);
      continue;
    }
    const text = read(path, name);
    if (text !== null) files[name] = text;
  }
  for (const name of NECESSARY) if (!out[`${DIR}${name}`]) errors.push(`out/ai-factory/${name} is missing.`);

  const report = read(REPORT, 'report.json') ?? '';
  const parsed = AgentReport.safeParse(jsonOf(report));
  if (!parsed.success) errors.push('out/report.json is missing or does not have the correct format.');

  const pipeline = files['pipeline.yaml'];
  if (pipeline !== undefined) {
    const built = await checks.build(pipeline, (path) => files[path.replace(/^\.ai-factory\//, '')]);
    if (!built.ok) errors.push(checks.redact(built.error));
    else if (!built.pipeline.check) errors.push('The pipeline has no check. Set check.run.');
    const approval = (yamlOf(pipeline) as { specApproval?: unknown } | null)?.specApproval;
    if (approval !== undefined && approval !== 'manual')
      errors.push('pipeline.yaml can set specApproval only to manual. Only a person can remove an approval.');
  }
  const notes = parsed.success ? parsed.data : { problems: [], decisions: [] };
  return { files, report, ...notes, errors };
}
