import { closesLine, type PrIssue, prEvidence } from '../github/pr';
import type { Task } from '../domain/task';
import { taskUrl } from '../task-repo';
import type { Deps } from './deps';
import type { screenshotUploader } from './screenshots';

export interface EpicPrStory {
  key: string;
  title: string;
  prUrl: string | null;
  commitUrl: string | null;
  taskUrl: string;
  skipped: boolean;
}

export const GITHUB_BODY_MAX = 65_536;

export interface StoryEvidence {
  heading: string;
  url: string;
  parts: { title: string; text: string }[];
  shots: string[];
}

export function epicPrBody(p: {
  issue: PrIssue;
  taskUrl: string;
  planSummary: string | null;
  stories: EpicPrStory[];
  evidence?: StoryEvidence[];
  maxLength?: number;
}): string {
  const where = (s: EpicPrStory) => {
    if (s.skipped) return 'skipped';
    if (s.prUrl) return s.prUrl;
    return s.commitUrl ? `[commit](${s.commitUrl})` : 'not merged';
  };
  const rows = p.stories.map(
    (s) => `| [\`${s.key}\`](${s.taskUrl}) | ${s.title.replace(/[\\|]/g, '\\$&')} | ${where(s)} |`,
  );
  const head = [
    closesLine(p.issue),
    `Epic page: ${p.taskUrl}`,
    ...(p.planSummary ? [`## Plan\n\n${p.planSummary}`] : []),
    `## Stories\n\nEach story had its own spec, review, and QA. Review this PR story by story: each story is one commit.\n\n| Story | Title | Change |\n| --- | --- | --- |\n${rows.join('\n')}`,
  ];
  const evidence = p.evidence ?? [];
  const body = (sections: string[]) =>
    [
      ...head,
      ...(sections.length ? [`## Evidence\n\n${sections.join('\n\n')}`] : []),
      '---\nOpened by AI Factory.',
    ].join('\n\n');
  const link = (e: StoryEvidence) => `[The evidence of the story](${e.url})`;
  const full = evidence.map((e) =>
    [`### ${e.heading}`, ...e.parts.map((x) => `#### ${x.title}\n\n${x.text}`)].join('\n\n'),
  );
  const max = p.maxLength ?? GITHUB_BODY_MAX;
  if (body(full).length <= max) return body(full);
  const short = evidence.map((e) => [`### ${e.heading}`, ...e.shots, link(e)].join('\n\n'));
  for (let i = short.length - 1; i >= 0 && body(short).length > max; i--) {
    short[i] = `### ${evidence[i]?.heading}\n\n${link(evidence[i] as StoryEvidence)}`;
  }
  return body(short);
}

export async function storyEvidence(
  { config, store }: Deps,
  stories: Task[],
  uploader: ReturnType<typeof screenshotUploader>,
): Promise<StoryEvidence[]> {
  const all: StoryEvidence[] = [];
  for (const s of stories) {
    if (s.storySkipped || s.prMergedAt === null) continue;
    const parts: StoryEvidence['parts'] = [];
    const shots: string[] = [];
    for (const e of prEvidence(await store.runs.listRuns(s.id))) {
      const published = await uploader.publish({ taskId: s.id, runId: e.runId }, e.text);
      parts.push({ title: e.title, text: published.text });
      shots.push(...published.shots);
    }
    if (!parts.length) continue;
    const heading = `\`${s.storyKey}\` ${s.title.replace(/\s+/g, ' ')}`;
    all.push({ heading, url: taskUrl(config, s.id), parts, shots });
  }
  return all;
}
