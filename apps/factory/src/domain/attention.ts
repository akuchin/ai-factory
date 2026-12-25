import {
  type AttentionDto,
  type Finding,
  isRunOfTask,
  type RunDto,
  type SpecVersionDto,
  type TaskDetailDto,
} from '@ai-factory/shared';

export type AttentionInput = Pick<
  TaskDetailDto,
  'state' | 'step' | 'note' | 'error' | 'prUrl' | 'prRound' | 'runs' | 'specVersions' | 'problems'
>;

const MAX_LINES = 10;
const MAX_CHARS = 300;

const line = (text: string | null | undefined): string => {
  const one = (text ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
  return one.length > MAX_CHARS ? `${one.slice(0, MAX_CHARS - 1)}…` : one;
};

const lines = (texts: (string | null | undefined)[]): string[] =>
  texts
    .map(line)
    .filter((t) => t !== '')
    .slice(0, MAX_LINES);

const lastRunError = ({ runs, step }: AttentionInput): string | null => {
  const failed = runs.filter((r) => r.error?.trim() && isRunOfTask(r, step));
  const newest = failed.reduce<RunDto | null>((a, r) => (!a || r.startedAt > a.startedAt ? r : a), null);
  return newest?.error ?? null;
};

const newestSpec = (versions: SpecVersionDto[]): SpecVersionDto | null =>
  versions.reduce<SpecVersionDto | null>((a, v) => (!a || v.version > a.version ? v : a), null);

const openQuestions = (versions: SpecVersionDto[]): string[] => {
  const spec = newestSpec(versions);
  if (!spec) return [];
  const answered = new Set(spec.answers.map((a) => a.questionId));
  return (spec.questions ?? []).filter((q) => !answered.has(q.id)).map((q) => q.question);
};

const blockingFindings = (runs: RunDto[]): Finding[] => {
  const reviews = runs.filter((r) => r.role === 'review' || r.role === 'qa');
  const prRound = Math.max(-Infinity, ...reviews.map((r) => r.prRound));
  const inPr = reviews.filter((r) => r.prRound === prRound);
  const round = Math.max(-Infinity, ...inPr.map((r) => r.round));
  return inPr
    .filter((r) => r.round === round)
    .flatMap((r) => r.findings)
    .filter((f) => f.severity === 'blocking');
};

export function taskAttention(input: AttentionInput): AttentionDto | null {
  switch (input.state) {
    case 'failed':
      return { reason: 'failed', details: lines([input.error?.trim() ? input.error : lastRunError(input)]) };
    case 'stopped':
      return { reason: 'stopped', details: lines([input.note, lastRunError(input)]) };
    case 'spec_review': {
      const questions = openQuestions(input.specVersions);
      if (questions.length > 0) return { reason: 'spec_questions', details: lines(questions) };
      const spec = newestSpec(input.specVersions);
      return { reason: 'spec_review', details: spec ? lines([`Spec v${spec.version} waits for approval.`]) : [] };
    }
    case 'needs_spec_change':
      return {
        reason: 'needs_spec_change',
        details: lines(input.problems.filter((p) => !p.resolvedAt).map((p) => p.content)),
      };
    case 'epic_blocked':
      return { reason: 'epic_blocked', details: lines([input.note]) };
    case 'pr_ready': {
      const blocking = blockingFindings(input.runs);
      if (blocking.length > 0) return { reason: 'blocking_findings', details: lines(blocking.map((f) => f.title)) };
      return { reason: 'pr_review', details: lines([input.prUrl]) };
    }
    default:
      return null;
  }
}
