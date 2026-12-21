export interface CiLimits {
  summaryChars: number;
  annotations: number;
  annotationChars: number;
  logLines: number;
  logChars: number;
  totalChars: number;
}

export interface CiAnnotation {
  path: string;
  startLine: number;
  level: string;
  title: string | null;
  message: string;
}

export interface CiJobStep {
  name: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface CiCheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  detailsUrl: string | null;
  outputTitle: string | null;
  outputSummary: string | null;
  app: { id: number | null; slug: string | null } | null;
  annotations: CiAnnotation[];
  jobSteps: CiJobStep[] | null;
  log: string | null;
}

export interface CiStatus {
  context: string;
  state: string;
  description: string | null;
  targetUrl: string | null;
}

export interface CiPrData {
  repo: string;
  number: number;
  checkRuns: CiCheckRun[];
  statuses: CiStatus[];
}

export interface CiIgnore {
  names: string[];
  appId: number | null;
}

const FAILED_CONCLUSIONS = ['failure', 'timed_out', 'startup_failure'];
const FAILED_STATES = ['failure', 'error'];
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');
const LOG_TIME = /^\ufeff?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) ?/;

export const isFailedCheckRun = (c: Pick<CiCheckRun, 'status' | 'conclusion'>): boolean =>
  c.status === 'completed' && c.conclusion !== null && FAILED_CONCLUSIONS.includes(c.conclusion);

export const isFailedStatus = (s: Pick<CiStatus, 'state'>): boolean => FAILED_STATES.includes(s.state);

export const countsCheckRun = (c: Pick<CiCheckRun, 'name' | 'app'>, ignore: CiIgnore): boolean =>
  !ignore.names.includes(c.name) && !(ignore.appId !== null && c.app?.id === ignore.appId);

function cut(text: string, max: number, unit: string): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n[cut by the factory: ${text.length - max} more ${unit}]`;
}

function stepLog(run: CiCheckRun, limits: CiLimits): string | null {
  if (run.app?.slug !== 'github-actions' || run.log === null) return null;
  const step = run.jobSteps?.find((s) => s.conclusion === 'failure' || s.conclusion === 'timed_out');
  const from = step?.startedAt ? Date.parse(step.startedAt) : Number.NaN;
  const to = step?.completedAt ? Date.parse(step.completedAt) : Number.NaN;
  const lines = run.log.split(/\r?\n/).flatMap((raw) => {
    const m = LOG_TIME.exec(raw);
    const time = m?.[1] ? Date.parse(m[1]) : Number.NaN;
    if (!Number.isNaN(from) && !Number.isNaN(time) && time < from - 999) return [];
    if (!Number.isNaN(to) && !Number.isNaN(time) && time > to + 999) return [];
    return [raw.replace(LOG_TIME, '').replace(ANSI, '')];
  });
  while (lines.length && lines[lines.length - 1]?.trim() === '') lines.pop();
  const kept = lines.slice(-limits.logLines);
  const lineMark = lines.length > kept.length ? `[cut by the factory: ${lines.length - kept.length} more lines]\n` : '';
  let text = kept.join('\n');
  let charMark = '';
  if (text.length > limits.logChars) {
    charMark = `[cut by the factory: ${text.length - limits.logChars} more characters]\n`;
    text = text.slice(-limits.logChars);
  }
  const title = `${step ? `Last lines of the failed step "${step.name}"` : 'Last lines of the log'}:`;
  return `${title}\n${lineMark}${charMark}\`\`\`\n${text}\n\`\`\``;
}

function checkRunPart(pr: CiPrData, run: CiCheckRun, limits: CiLimits): string {
  const out = [`## Check "${run.name}" of ${pr.repo}#${pr.number}: ${run.conclusion}`];
  if (run.detailsUrl) out.push(`Details: ${run.detailsUrl}`);
  if (run.outputTitle) out.push(`Title: ${run.outputTitle}`);
  if (run.outputSummary) out.push(`Summary:\n${cut(run.outputSummary, limits.summaryChars, 'characters')}`);
  const rank = (a: CiAnnotation) => (a.level === 'failure' ? 0 : 1);
  const sorted = [...run.annotations].sort((a, b) => rank(a) - rank(b));
  if (sorted.length) {
    const lines = sorted.slice(0, limits.annotations).map((a) => {
      const text = [a.title, a.message].filter(Boolean).join(': ');
      return `- ${a.path}:${a.startLine} [${a.level}] ${cut(text, limits.annotationChars, 'characters')}`;
    });
    if (sorted.length > limits.annotations) {
      lines.push(`[cut by the factory: ${sorted.length - limits.annotations} more annotations]`);
    }
    out.push(`Annotations:\n${lines.join('\n')}`);
  }
  const log = stepLog(run, limits);
  if (log) out.push(log);
  return out.join('\n');
}

function statusPart(pr: CiPrData, s: CiStatus): string {
  const out = [`## Status "${s.context}" of ${pr.repo}#${pr.number}: ${s.state}`];
  if (s.description) out.push(`Description: ${s.description}`);
  if (s.targetUrl) out.push(`Details: ${s.targetUrl}`);
  return out.join('\n');
}

export function buildCiFailureContext(data: CiPrData[], limits: CiLimits, ignore: CiIgnore): string | null {
  const parts = data.flatMap((pr) => [
    ...pr.checkRuns
      .filter((c) => isFailedCheckRun(c) && countsCheckRun(c, ignore))
      .map((c) => checkRunPart(pr, c, limits)),
    ...pr.statuses.filter((s) => isFailedStatus(s) && !ignore.names.includes(s.context)).map((s) => statusPart(pr, s)),
  ]);
  if (!parts.length) return null;
  const text = `# Failed CI checks\n\n${parts.join('\n\n')}\n`;
  return cut(text, limits.totalChars, 'characters');
}

export type ChecksResult = 'passed' | 'failed' | 'pending' | 'none';

export interface ChecksSummary {
  result: ChecksResult;
  names: string[];
}

export function mergeSummaries(list: ChecksSummary[]): ChecksSummary {
  const names = (result: ChecksResult) => [...new Set(list.filter((s) => s.result === result).flatMap((s) => s.names))];
  for (const result of ['failed', 'pending'] as const) {
    if (list.some((s) => s.result === result)) return { result, names: names(result) };
  }
  return { result: list.some((s) => s.result === 'passed') ? 'passed' : 'none', names: [] };
}

export function summarizeChecks(data: Pick<CiPrData, 'checkRuns' | 'statuses'>[], ignore: CiIgnore): ChecksSummary {
  const failed: string[] = [];
  const pending: string[] = [];
  let counted = 0;
  for (const pr of data) {
    for (const run of pr.checkRuns) {
      if (!countsCheckRun(run, ignore)) continue;
      counted++;
      if (isFailedCheckRun(run)) failed.push(run.name);
      else if (run.status !== 'completed') pending.push(run.name);
    }
    for (const status of pr.statuses) {
      if (ignore.names.includes(status.context)) continue;
      counted++;
      if (isFailedStatus(status)) failed.push(status.context);
      else if (status.state === 'pending') pending.push(status.context);
    }
  }
  const unique = (names: string[]) => [...new Set(names)];
  if (failed.length) return { result: 'failed', names: unique(failed) };
  if (pending.length) return { result: 'pending', names: unique(pending) };
  return { result: counted ? 'passed' : 'none', names: [] };
}
