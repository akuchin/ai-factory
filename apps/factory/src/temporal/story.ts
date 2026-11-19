import type { EpicPlan } from '@ai-factory/shared';
import type { IssueSnapshot } from '../domain/issue';
import type { RepoConfig } from '../config';
import { epicBranchFor } from '../domain/branches';
import type { Task } from '../domain/task';
import { type Deps, taskUrl } from './deps';

/**
 * A story has no issue. The agent gets the story of the plan as the issue, and the epic issue below it.
 * The comments of the epic are not in it: the approved plan already took them.
 */
export async function taskIssue(deps: Deps, repo: RepoConfig, task: Task): Promise<IssueSnapshot> {
  const epic = await deps.github.issueSnapshot(repo, task.issueNumber);
  if (task.kind !== 'story' || !task.story) return epic;
  const s = task.story;
  const acceptance = s.acceptance.length ? `\n\n## Acceptance\n\n${s.acceptance.map((a) => `- ${a}`).join('\n')}` : '';
  return {
    ...epic,
    title: s.title,
    body:
      `${s.body}${acceptance}\n\n` +
      `## Epic #${epic.number}: ${epic.title}\n\n` +
      `This story is \`${s.key}\`, a part of the epic below. /work/in/epic.json has the plan and the state of each story.\n\n` +
      epic.body,
    comments: [],
  };
}

export interface EpicContext {
  epic: { issue: number; title: string; url: string; branch: string };
  /** The story of this run. null for the plan step. */
  story: string | null;
  stories: {
    key: string;
    title: string;
    dependsOn: string[];
    areas: string[];
    state: string;
    pr: string | null;
    /** The "Summary" of the approved spec of the story. */
    specSummary: string | null;
  }[];
}

/** The input /work/in/epic.json of a story run and of a plan run after the start of the epic. */
export async function epicContext(deps: Deps, task: Task): Promise<EpicContext | null> {
  const { store } = deps;
  let epicId: number | null = null;
  if (task.kind === 'story') epicId = task.epicId;
  else if (task.kind === 'epic') epicId = task.id;
  if (epicId === null) return null;
  const epic = task.kind === 'epic' ? task : await store.getTask(epicId);
  if (!epic) return null;
  const stories = await store.listStories(epicId);
  if (!stories.length) return null;
  const rows: EpicContext['stories'] = [];
  for (const s of stories) {
    if (!s.story) continue;
    const spec = s.state === 'merged' || s.state === 'pr_ready' ? await store.latestSpec(s.id) : null;
    rows.push({
      key: s.storyKey,
      title: s.title,
      dependsOn: s.story.dependsOn,
      areas: s.story.areas,
      state: s.storySkipped ? 'skipped' : s.state,
      pr: s.prUrl,
      specSummary: spec ? summarySection(spec.content) : null,
    });
  }
  return {
    epic: {
      issue: epic.issueNumber,
      title: epic.title,
      url: taskUrl(deps.config, epic.id),
      branch: epicBranchFor(epic.issueNumber),
    },
    story: task.kind === 'story' ? task.storyKey : null,
    stories: rows,
  };
}

/** The text of "## Summary" up to the next heading of the same level. */
export function summarySection(markdown: string): string | null {
  const m = /^## Summary[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(markdown);
  const text = m?.[1]?.trim();
  return text || null;
}

export function planOf(content: unknown): EpicPlan | null {
  return content && typeof content === 'object' && Array.isArray((content as EpicPlan).stories)
    ? (content as EpicPlan)
    : null;
}
