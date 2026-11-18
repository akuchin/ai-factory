import type { TaskState } from './states';

export interface EpicStory {
  /** Unique in the plan. It is a part of the story branch: factory/<issue>-<key>. */
  key: string;
  title: string;
  body: string;
  acceptance: string[];
  dependsOn: string[];
  /** Folders or files. Two stories with a common area do not run at the same time. */
  areas: string[];
}

export interface EpicPlan {
  stories: EpicStory[];
}

export const STORY_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const MAX_STORIES = 30;

/** Returns the problems. An empty list: the plan is correct. */
export function planProblems(plan: EpicPlan): string[] {
  const problems: string[] = [];
  if (plan.stories.length === 0) problems.push('The plan has no stories.');
  if (plan.stories.length > MAX_STORIES) problems.push(`The plan has more than ${MAX_STORIES} stories.`);
  const keys = new Set<string>();
  for (const s of plan.stories) {
    if (!STORY_KEY_PATTERN.test(s.key)) {
      problems.push(`The key "${s.key}" is not correct. Use 1 to 40 lowercase letters, digits, and "-".`);
    }
    if (keys.has(s.key)) problems.push(`The key "${s.key}" is two times in the plan.`);
    keys.add(s.key);
  }
  for (const s of plan.stories) {
    for (const d of s.dependsOn) {
      if (d === s.key) problems.push(`The story "${s.key}" depends on itself.`);
      else if (!keys.has(d)) problems.push(`The story "${s.key}" depends on "${d}", which is not in the plan.`);
    }
  }
  if (problems.length) return problems;
  const cycle = findCycle(plan);
  if (cycle) problems.push(`The dependencies have a cycle: ${cycle.join(' -> ')}.`);
  return problems;
}

function findCycle(plan: EpicPlan): string[] | null {
  const deps = new Map(plan.stories.map((s) => [s.key, s.dependsOn]));
  const state = new Map<string, 'open' | 'done'>();
  const path: string[] = [];
  const visit = (key: string): string[] | null => {
    if (state.get(key) === 'done') return null;
    if (state.get(key) === 'open') return [...path.slice(path.indexOf(key)), key];
    state.set(key, 'open');
    path.push(key);
    for (const d of deps.get(key) ?? []) {
      const found = visit(d);
      if (found) return found;
    }
    path.pop();
    state.set(key, 'done');
    return null;
  };
  for (const s of plan.stories) {
    const found = visit(s.key);
    if (found) return found;
  }
  return null;
}

/** "src/db/" and "src/db/store.ts" overlap. */
export function areasOverlap(a: string[], b: string[]): boolean {
  const norm = (x: string) => x.replace(/^\.?\//, '').replace(/\/+$/, '');
  return a.some((x) =>
    b.some((y) => {
      const p = norm(x);
      const q = norm(y);
      return p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`) || p === '' || q === '';
    }),
  );
}

/**
 * The stories that can start now, in the order of the plan. A done story is merged or skipped.
 * A story waits while a running story has a common area.
 */
export function readyStories(
  plan: EpicPlan,
  o: { done: ReadonlySet<string>; started: ReadonlySet<string>; running: ReadonlySet<string>; max: number },
): EpicStory[] {
  const ready: EpicStory[] = [];
  const busy = plan.stories.filter((s) => o.running.has(s.key));
  for (const s of plan.stories) {
    if (busy.length + ready.length >= o.max) break;
    if (o.done.has(s.key) || o.started.has(s.key)) continue;
    if (!s.dependsOn.every((d) => o.done.has(d))) continue;
    if ([...busy, ...ready].some((x) => areasOverlap(x.areas, s.areas))) continue;
    ready.push(s);
  }
  return ready;
}

export interface EpicStoryDto extends EpicStory {
  /** null: the factory did not create the task yet. */
  taskId: number | null;
  state: TaskState | null;
  skipped: boolean;
  prNumber: number | null;
  prUrl: string | null;
  /** A story that the factory merged with no PR: its commit on the epic branch. */
  mergedSha: string | null;
  costUsd: number;
}

export interface EpicDto {
  /** The plan of the approved version. null before the approval. */
  plan: EpicPlan | null;
  planVersion: number | null;
  branch: string | null;
  stories: EpicStoryDto[];
  /** The stories that a PR round of the final PR added. They are not in the plan. */
  fixStories: EpicStoryDto[];
}

export interface StoryRefDto {
  epicTaskId: number;
  epicTitle: string;
  key: string;
  baseBranch: string;
}

/** A Mermaid graph of the stories. The class of each node is the state group. */
export function planGraph(stories: (EpicStory & { state?: TaskState | null; skipped?: boolean })[]): string {
  const id = (k: string) => `s_${k.replace(/-/g, '_')}`;
  const text = (t: string) => t.replace(/["[\]{}()<>]/g, ' ').trim();
  const lines = ['flowchart TD'];
  for (const s of stories) lines.push(`  ${id(s.key)}["${text(s.key)}: ${text(s.title)}"]`);
  for (const s of stories) for (const d of s.dependsOn) lines.push(`  ${id(d)} --> ${id(s.key)}`);
  const group = (s: { state?: TaskState | null; skipped?: boolean }) => {
    if (s.skipped) return 'skipped';
    if (!s.state) return null;
    if (s.state === 'merged') return 'merged';
    if (['failed', 'stopped', 'cancelled', 'pr_closed', 'needs_spec_change', 'spec_review'].includes(s.state))
      return 'attention';
    return 'running';
  };
  const classes = { merged: '#2da44e', running: '#0969da', attention: '#d4a72c', skipped: '#8c959f' };
  for (const [name, color] of Object.entries(classes)) {
    const keys = stories.filter((s) => group(s) === name).map((s) => id(s.key));
    if (!keys.length) continue;
    lines.push(`  classDef ${name} fill:${color},color:#fff,stroke:${color}`);
    lines.push(`  class ${keys.join(',')} ${name}`);
  }
  return lines.join('\n');
}
