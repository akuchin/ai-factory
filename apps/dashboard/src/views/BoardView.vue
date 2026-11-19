<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  NEEDS_PERSON_STATES,
  RETRYABLE_STATES,
  STOPPABLE_STATES,
  taskStage,
  type TaskDto,
  type TaskState,
} from '@ai-factory/shared';
import { api, useChanges } from '../api';
import { canApprove } from '../auth';
import { useMe } from '../composables/useMe';
import { useAsyncAction } from '../composables/useAsyncAction';
import { useNow } from '../composables/useNow';
import { readStored, writeStored } from '../storage';
import {
  epicMark,
  epicOpenKey,
  storyLabel,
  groupRows,
  initialOpen,
  rowGroup,
  rowUpdated,
  type BoardRow,
} from '../epic';
import { ago, cost, duration, stateNote, taskWorkMs } from '../format';
import StateBadge from '../components/StateBadge.vue';
import PrLinks from '../components/PrLinks.vue';
import EpicToggle from '../components/EpicToggle.vue';
import EpicSummary from '../components/EpicSummary.vue';
import EpicLane from '../components/EpicLane.vue';
import { LANE_COLUMNS, boardSummary, buildLanes, columnCounts, laneOpen, type Lane } from '../lanes';

type View = 'inbox' | 'table';
type Group = 'attention' | 'active' | 'done' | 'cancelled';
type Filter = 'all' | Group;

const VIEW_KEY = 'board.view';
const GROUP_KEY = 'board.inbox.group';
const DONE_PREVIEW = 5;

const route = useRoute();
const router = useRouter();

const tasks = ref<TaskDto[]>([]);
const { busy, error, run, load } = useAsyncAction();
const actingId = ref<number | null>(null);
const showAllDone = ref(false);
const showCancelled = ref(false);
const filter = ref<Filter>('all');
const now = useNow();

useChanges(['tasks'], () =>
  load(async () => {
    tasks.value = await api.tasks();
  }),
);

// The view comes from the URL. Without it, the last view that the person selected.
function storedView(): View {
  return readStored(VIEW_KEY) === 'table' ? 'table' : 'inbox';
}
const view = computed<View>(() => {
  const q = route.query.view;
  return q === 'table' || q === 'inbox' ? q : storedView();
});
function setView(v: View) {
  writeStored(VIEW_KEY, v);
  router.replace({ query: { ...route.query, view: v } });
}

const DONE_STATES: readonly TaskState[] = ['pr_ready', 'pr_closed', 'merged'];

const GROUP_ORDER: Record<Group, number> = { attention: 0, active: 1, done: 2, cancelled: 3 };

function group(t: TaskDto): Group {
  if (NEEDS_PERSON_STATES.includes(t.state)) return 'attention';
  if (DONE_STATES.includes(t.state)) return 'done';
  if (t.state === 'cancelled') return 'cancelled';
  return 'active';
}

const byUpdated = (a: TaskDto, b: TaskDto) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
const ofGroup = (g: Group) => tasks.value.filter((t) => group(t) === g).sort(byUpdated);

const attention = computed(() => ofGroup('attention'));
const active = computed(() => ofGroup('active'));
const done = computed(() => ofGroup('done'));
const cancelled = computed(() => ofGroup('cancelled'));
const queued = computed(() => active.value.filter((t) => t.state === 'queued').length);
const running = computed(() => active.value.filter((t) => t.activeRunStartedAt).length);

const LANES = [
  { id: 'queued', title: 'Queued', states: ['queued'] },
  { id: 'spec', title: 'Spec', states: ['spec_running'] },
  { id: 'coding', title: 'Coding', states: ['coding', 'stories_running'] },
  { id: 'reviewing', title: 'Review & QA', states: ['reviewing'] },
] as const;
const lanes = computed(() =>
  LANES.map((l) => ({
    ...l,
    tasks: active.value.filter((t) => (l.states as readonly TaskState[]).includes(t.state)),
  })),
);

type Mode = 'epic' | 'flat';
const mode = ref<Mode>(readStored(GROUP_KEY) === 'flat' ? 'flat' : 'epic');
function setMode(m: Mode) {
  mode.value = m;
  writeStored(GROUP_KEY, m);
}

const epicLanes = computed(() => buildLanes(active.value, attention.value, tasks.value));
const laneCounts = computed(() => columnCounts(epicLanes.value));
const summary = computed(() => boardSummary(epicLanes.value));

// The lanes use their own maps and the same stored key as the epic rows of the tables.
const laneClicked = reactive(new Map<number, boolean>());
const laneLoaded = new Map<number, boolean>();
function isLaneOpen(lane: Lane): boolean {
  const epic = lane.epic;
  if (!epic) return true;
  const c = laneClicked.get(epic.id);
  if (c !== undefined) return c;
  const known = laneLoaded.get(epic.id);
  if (known !== undefined) return known;
  const first = laneOpen(epic, lane.stories, { getItem: readStored });
  laneLoaded.set(epic.id, first);
  return first;
}
function toggleLane(lane: Lane) {
  if (!lane.epic) return;
  setLaneOpen(lane.epic.id, !isLaneOpen(lane));
}
function setLaneOpen(id: number, next: boolean) {
  laneClicked.set(id, next);
  writeStored(epicOpenKey(id), next ? 'open' : 'closed');
}
function collapseAll() {
  for (const l of epicLanes.value) if (l.epic) setLaneOpen(l.epic.id, false);
}

// The open state of the epics. A click decides for the rest of the page session.
const clicked = reactive(new Map<number, boolean>());
const loaded = new Map<number, boolean>();
function isOpen(epic: TaskDto, all: TaskDto[]): boolean {
  const c = clicked.get(epic.id);
  if (c !== undefined) return c;
  const known = loaded.get(epic.id);
  if (known !== undefined) return known;
  const first = initialOpen(epic, all, { getItem: readStored });
  loaded.set(epic.id, first);
  return first;
}
function toggleEpic(epic: TaskDto, all: TaskDto[]) {
  const next = !isOpen(epic, all);
  clicked.set(epic.id, next);
  writeStored(epicOpenKey(epic.id), next ? 'open' : 'closed');
}

/** One line of a table: a task, an epic with its summary, or a story of an open epic. */
interface Line {
  t: TaskDto;
  epic?: { all: TaskDto[]; open: boolean };
  story?: true;
}
function lines(rows: BoardRow[]): Line[] {
  return rows.flatMap((r): Line[] => {
    if (r.kind === 'task') return [{ t: r.task }];
    const open = isOpen(r.epic, r.all);
    return [
      { t: r.epic, epic: { all: r.all, open } },
      ...(open ? r.stories.map((t): Line => ({ t, story: true })) : []),
    ];
  });
}

const byRowUpdated = (a: BoardRow, b: BoardRow) => rowUpdated(b) - rowUpdated(a);
const finishedMatch = (t: TaskDto) => DONE_STATES.includes(t.state) || (showCancelled.value && t.state === 'cancelled');
const finishedGroups = computed(() => groupRows(tasks.value, finishedMatch, byRowUpdated));
const finishedRows = computed(() =>
  lines(showAllDone.value ? finishedGroups.value : finishedGroups.value.slice(0, DONE_PREVIEW)),
);
const finishedTotal = computed(() => finishedGroups.value.length);

const FILTERS = computed(() => [
  { id: 'all' as const, title: 'All', n: tasks.value.length },
  { id: 'attention' as const, title: 'Needs you', n: attention.value.length },
  { id: 'active' as const, title: 'In progress', n: active.value.length },
  { id: 'done' as const, title: 'Done', n: done.value.length },
  { id: 'cancelled' as const, title: 'Cancelled', n: cancelled.value.length },
]);
const rank = (t: TaskDto) => GROUP_ORDER[group(t)];
const tableRows = computed(() =>
  lines(
    groupRows(
      tasks.value,
      (t) => filter.value === 'all' || group(t) === filter.value,
      (a, b) => rowGroup(a, rank) - rowGroup(b, rank) || rowUpdated(b) - rowUpdated(a),
    ),
  ),
);

const STAGES = ['Queued', 'Spec', 'Spec review', 'Coding', 'Review & QA', 'PR'];
function stage(t: TaskDto): number {
  return taskStage(t.state, t.stepState);
}
function stageTone(t: TaskDto): string {
  if (DONE_STATES.includes(t.state)) return 'ok';
  if (t.state === 'failed') return 'bad';
  if (NEEDS_PERSON_STATES.includes(t.state)) return 'warn';
  if (t.state === 'cancelled') return 'muted';
  return 'info';
}

function waitingMs(t: TaskDto): number {
  return now.value - Date.parse(t.updatedAt);
}

function attentionText(t: TaskDto): string {
  switch (t.state) {
    case 'spec_review':
      return t.note ?? 'The spec waits for a review.';
    case 'needs_spec_change':
      return t.error ?? t.note ?? 'The developer agent found a problem in the spec.';
    case 'epic_blocked':
      return t.error ?? 'A story or the sync with the default branch blocks the epic.';
    default:
      return t.error ?? t.note ?? '';
  }
}

function reviewLink(t: TaskDto): { to: string; title: string } | null {
  if (t.state === 'spec_review')
    return { to: `/tasks/${t.id}#spec`, title: t.kind === 'epic' ? 'Review plan' : 'Review spec' };
  if (t.state === 'epic_blocked') return { to: `/tasks/${t.id}#epic`, title: 'Decide' };
  if (t.state === 'needs_spec_change') return { to: `/tasks/${t.id}#problem`, title: 'Decide' };
  return null;
}
const attentionRows = computed(() => attention.value.map((t) => ({ t, link: reviewLink(t) })));
const tableRowLinks = computed(() => tableRows.value.map((line) => ({ ...line, link: reviewLink(line.t) })));
const me = useMe();
const canRetry = (t: TaskDto) => canApprove(me.value, t.repo) && RETRYABLE_STATES.includes(t.state);
const canStop = (t: TaskDto) => canApprove(me.value, t.repo) && STOPPABLE_STATES.includes(t.state);

async function act(t: TaskDto, action: 'stop' | 'retry') {
  actingId.value = t.id;
  await run(() => (action === 'stop' ? api.stop(t.id) : api.retry(t.id)));
  actingId.value = null;
}
</script>

<template>
  <div class="page-head">
    <div class="head-left">
      <h1>Board</h1>
      <span class="sub summary">
        <b>{{ running }}</b> running · <b>{{ queued }}</b> queued · <b>{{ tasks.length }}</b> tasks · updates live
      </span>
    </div>
    <div class="segmented" role="group" aria-label="Board view">
      <button :class="{ on: view === 'inbox' }" :aria-pressed="view === 'inbox'" @click="setView('inbox')">
        Inbox
      </button>
      <button :class="{ on: view === 'table' }" :aria-pressed="view === 'table'" @click="setView('table')">
        Table
      </button>
    </div>
  </div>
  <p v-if="error" class="error-box">{{ error }}</p>

  <template v-if="view === 'inbox'">
    <section class="block">
      <div class="block-head">
        <h2>Needs you</h2>
        <span class="badge" :class="attention.length ? 'warn' : ''">{{ attention.length }}</span>
        <span class="sub hint">The factory does not continue these tasks without a person.</span>
      </div>
      <div v-if="attention.length === 0" class="card quiet">Nothing waits for you.</div>
      <div v-else class="attention-grid">
        <article
          v-for="{ t, link } in attentionRows"
          :key="t.id"
          class="card attention"
          :class="{ 'attention-failed': t.state === 'failed' }"
        >
          <div class="spread">
            <span class="row">
              <RouterLink :to="`/tasks/${t.id}`" class="mono sub">{{ t.repo }}#{{ t.issueNumber }}</RouterLink>
              <span v-if="epicMark(t)" class="badge epic-mark">{{ epicMark(t) }}</span>
            </span>
            <StateBadge :state="t.state" />
          </div>
          <RouterLink :to="`/tasks/${t.id}`" class="attention-title">{{ t.title }}</RouterLink>
          <div class="detail" :class="{ 'detail-failed': t.state === 'failed' }">{{ attentionText(t) }}</div>
          <div class="sub small">
            <template v-if="t.step"
              >step {{ t.step }}<template v-if="t.round > 0"> · fix round {{ t.round }}</template> ·
            </template>
            waits {{ duration(waitingMs(t)) }}
          </div>
          <div class="actions attention-actions">
            <RouterLink v-if="link" :to="link.to" class="button primary">{{ link.title }}</RouterLink>
            <button v-if="canRetry(t)" class="primary" :disabled="busy && actingId === t.id" @click="act(t, 'retry')">
              Retry
            </button>
            <RouterLink :to="`/tasks/${t.id}`" class="button">Open log</RouterLink>
          </div>
        </article>
      </div>
    </section>

    <section class="block">
      <div class="block-head">
        <h2>In progress</h2>
        <span class="badge" :class="active.length ? 'info' : ''">{{ active.length }}</span>
        <span v-if="mode === 'epic'" class="sub">
          {{ summary.epics }} epics · {{ summary.stories }} stories · {{ summary.tasks }} tasks
        </span>
        <span class="block-tools">
          <button v-if="mode === 'epic' && summary.epics > 0" type="button" @click="collapseAll">Collapse all</button>
          <span class="segmented" role="group" aria-label="Group the cards">
            <button :class="{ on: mode === 'epic' }" :aria-pressed="mode === 'epic'" @click="setMode('epic')">
              Group by epic
            </button>
            <button :class="{ on: mode === 'flat' }" :aria-pressed="mode === 'flat'" @click="setMode('flat')">
              Flat
            </button>
          </span>
        </span>
      </div>
      <div v-if="active.length === 0" class="card quiet">No agent works now.</div>
      <div v-else-if="mode === 'epic' && epicLanes.length > 0" class="card lanes-box">
        <div class="lane-cols">
          <div v-for="c in LANE_COLUMNS" :key="c.id" class="col-head">
            <span>{{ c.title }}</span><span class="count">{{ laneCounts[c.id] }}</span>
          </div>
        </div>
        <EpicLane
          v-for="l in epicLanes"
          :key="l.epic?.id ?? 'tasks'"
          :lane="l"
          :open="isLaneOpen(l)"
          :now="now"
          @toggle="toggleLane(l)"
        />
      </div>
      <div v-else-if="mode === 'epic'" class="card quiet">No agent works now.</div>
      <div v-else class="card lanes">
        <div v-for="l in lanes" :key="l.id" class="lane" :class="{ dim: l.tasks.length === 0 }">
          <header><span>{{ l.title }}</span><span class="count">{{ l.tasks.length }}</span></header>
          <RouterLink v-for="t in l.tasks" :key="t.id" :to="`/tasks/${t.id}`" class="mini">
            <div class="spread">
              <span class="mono sub">#{{ t.issueNumber }}</span>
              <span v-if="t.activeRunStartedAt" class="live-meta">
                <span class="dot live"></span>{{ duration(taskWorkMs(t, now)) }} · {{ cost(t.costUsd) }}
              </span>
              <span v-else class="sub small">{{ ago(t.updatedAt, now) }}</span>
            </div>
            <div class="mini-title">{{ t.title }}</div>
            <span v-if="epicMark(t)" class="badge epic-mark">{{ epicMark(t) }}</span>
            <div v-if="t.prRound > 0 || t.round > 0" class="sub small">
              <template v-if="t.prRound > 0">PR round {{ t.prRound }}</template
              ><template v-if="t.prRound > 0 && t.round > 0"> · </template
              ><template v-if="t.round > 0">fix round {{ t.round }}</template>
            </div>
          </RouterLink>
        </div>
      </div>
    </section>

    <section class="block">
      <div class="block-head">
        <h2>Done</h2>
        <span class="badge" :class="done.length ? 'ok' : ''">{{ done.length }} with a PR</span>
        <label class="toggle sub">
          <input v-model="showCancelled" type="checkbox"> Show cancelled ({{ cancelled.length }})
        </label>
      </div>
      <div v-if="finishedTotal === 0" class="card quiet">No finished tasks yet.</div>
      <div v-else class="card table-box">
        <table>
          <thead>
            <tr>
              <th>Task</th>
              <th>Pull request</th>
              <th>State</th>
              <th class="num">Run time</th>
              <th class="num">Cost</th>
              <th class="num">Finished</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="{ t, epic, story } in finishedRows" :key="t.id" :class="{ 'story-row': story }">
              <td :class="['task-cell', { 'story-cell': story }]">
                <div class="tree">
                  <span class="gutter"
                    ><EpicToggle v-if="epic" :open="epic.open" @toggle="toggleEpic(t, epic.all)" /></span
                  >
                  <div class="tree-body">
                    <RouterLink :to="`/tasks/${t.id}`" class="cell-title">
                      <span class="mono sub">{{ story ? storyLabel(t) : `#${t.issueNumber}` }}</span> {{ t.title }}
                    </RouterLink>
                    <span v-if="!epic && !story && epicMark(t)" class="badge epic-mark">{{ epicMark(t) }}</span>
                    <EpicSummary v-if="epic" :all="epic.all" />
                    <span v-if="!t.labelPresent" class="badge warn">label removed</span>
                  </div>
                </div>
              </td>
              <td>
                <PrLinks v-if="t.prUrl || t.withPrs.length" :task="t" />
                <span v-else class="sub">—</span>
              </td>
              <td>
                <span class="state-cell" :title="stateNote(t.state, t.note) ?? undefined">
                  <StateBadge :state="t.state" />
                  <span
                    v-if="stateNote(t.state, t.note)"
                    class="info-mark"
                    :aria-label="stateNote(t.state, t.note) ?? undefined"
                    >ⓘ</span
                  >
                </span>
              </td>
              <td class="num">{{ duration(t.runMs) }}</td>
              <td class="num">{{ cost(t.costUsd) }}</td>
              <td class="num sub" :title="t.finishedAt ?? t.updatedAt">{{ ago(t.finishedAt ?? t.updatedAt, now) }}</td>
            </tr>
          </tbody>
        </table>
        <button v-if="finishedTotal > DONE_PREVIEW" class="more" @click="showAllDone = !showAllDone">
          {{ showAllDone ? 'Show less' : `Show ${finishedTotal - DONE_PREVIEW} more` }}
        </button>
      </div>
    </section>
  </template>

  <template v-else>
    <div class="segmented filters" role="group" aria-label="Filter tasks">
      <button
        v-for="f in FILTERS"
        :key="f.id"
        :class="{ on: filter === f.id }"
        :aria-pressed="filter === f.id"
        @click="filter = f.id"
      >
        {{ f.title }} <span class="n" :class="{ hot: f.id === 'attention' && f.n > 0 }">{{ f.n }}</span>
      </button>
    </div>
    <div class="card table-box">
      <table class="tasks">
        <thead>
          <tr>
            <th>Task</th>
            <th>Pipeline</th>
            <th>State</th>
            <th class="num">Run time</th>
            <th class="num">Cost</th>
            <th class="num">Updated</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="{ t, link, epic, story } in tableRowLinks"
            :key="t.id"
            :class="{ hot: group(t) === 'attention', 'story-row': story }"
          >
            <td :class="['task-cell', { 'story-cell': story }]">
              <div class="tree">
                <span class="gutter"
                  ><EpicToggle v-if="epic" :open="epic.open" @toggle="toggleEpic(t, epic.all)" /></span
                >
                <div class="tree-body">
                  <RouterLink :to="`/tasks/${t.id}`" class="cell-title">
                    <span class="mono sub">{{ story ? storyLabel(t) : `${t.repo}#${t.issueNumber}` }}</span>
                    <span>{{ t.title }}</span>
                  </RouterLink>
                  <span v-if="!epic && !story && epicMark(t)" class="badge epic-mark">{{ epicMark(t) }}</span>
                  <EpicSummary v-if="epic" :all="epic.all" />
                </div>
              </div>
            </td>
            <td>
              <div class="stages" :class="`stages-${stageTone(t)}`" :title="STAGES[stage(t)]">
                <span
                  v-for="(s, i) in STAGES"
                  :key="s"
                  class="seg"
                  :class="{ 'seg-past': i < stage(t), cur: i === stage(t), all: DONE_STATES.includes(t.state) }"
                ></span>
              </div>
              <div class="sub small">{{ stage(t) + 1 }} of {{ STAGES.length }} · {{ STAGES[stage(t)] }}</div>
            </td>
            <td>
              <StateBadge :state="t.state" />
              <div v-if="t.state === 'failed' && t.error" class="small bad clip" :title="t.error">{{ t.error }}</div>
              <div v-else-if="t.round > 0" class="sub small">fix round {{ t.round }}</div>
              <div v-if="!t.labelPresent" class="small warn-text">label removed</div>
            </td>
            <td class="num">
              <span v-if="t.activeRunStartedAt" class="live-meta"
                ><span class="dot live"></span>{{ duration(taskWorkMs(t, now)) }}</span
              >
              <template v-else>{{ t.runMs ? duration(t.runMs) : '—' }}</template>
            </td>
            <td class="num">{{ t.costUsd ? cost(t.costUsd) : '—' }}</td>
            <td class="num sub" :title="t.updatedAt">{{ ago(t.updatedAt, now) }}</td>
            <td class="act">
              <RouterLink v-if="link" :to="link.to" class="button primary small-btn">{{ link.title }}</RouterLink>
              <button
                v-else-if="canRetry(t)"
                class="primary small-btn"
                :disabled="busy && actingId === t.id"
                @click="act(t, 'retry')"
              >
                Retry
              </button>
              <button
                v-else-if="canStop(t)"
                class="danger small-btn"
                :disabled="busy && actingId === t.id"
                @click="act(t, 'stop')"
              >
                Stop
              </button>
              <PrLinks v-else-if="t.prUrl || t.withPrs.length" :task="t" buttons />
            </td>
          </tr>
          <tr v-if="tableRows.length === 0">
            <td colspan="7" class="empty">No tasks.</td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>
</template>

<style scoped>
.summary b {
  color: var(--text);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.filters {
  margin-bottom: 12px;
}
.n {
  color: var(--muted);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  margin-left: 4px;
}
.n.hot {
  color: var(--warn);
  font-weight: 600;
}

.toggle {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  cursor: pointer;
}

.spread {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.epic-mark {
  align-self: flex-start;
  font-family: var(--mono);
  font-size: 11px;
}
.warn-text {
  color: var(--warn);
}

.attention-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 12px;
}
.attention {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.attention-failed {
  border-color: color-mix(in srgb, var(--bad) 35%, var(--border));
}
.attention-title {
  font-weight: 600;
  font-size: 15px;
  color: var(--text);
}
.detail {
  font-size: 13px;
  color: var(--muted);
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.detail-failed {
  color: var(--bad);
}
.attention-actions {
  margin-top: 6px;
}

.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 6px 14px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  white-space: nowrap;
}
.button:hover {
  text-decoration: none;
  background: var(--surface-2);
}
.button.primary {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff;
}
.button.primary:hover {
  filter: brightness(1.1);
  background: var(--accent);
}

.block-tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}
.lanes-box {
  padding: 12px;
  overflow-x: auto;
}
.lane-cols {
  display: grid;
  grid-template-columns: repeat(4, minmax(180px, 1fr));
  gap: 12px;
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
  margin-bottom: 8px;
}
.col-head {
  display: flex;
  justify-content: space-between;
}
.lanes {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  padding: 12px;
}
.lane {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.lane header {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
}
.lane.dim header {
  opacity: 0.55;
}
.count {
  font-variant-numeric: tabular-nums;
}
.mini {
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 8px 10px;
  color: var(--text);
}
.mini:hover {
  text-decoration: none;
  border-color: var(--accent);
}
.mini-title {
  font-weight: 500;
  overflow-wrap: anywhere;
}
.live-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--info);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.cell-title {
  color: var(--text);
  font-weight: 500;
  margin-right: 6px;
}
.info-mark {
  margin-left: 6px;
  color: var(--muted);
  cursor: help;
}
.more {
  display: block;
  width: 100%;
  border: 0;
  border-top: 1px solid var(--border);
  border-radius: 0;
  color: var(--accent);
  text-align: left;
  padding: 10px 14px;
}

table.tasks {
  min-width: 1000px;
}
.tasks tr.hot td {
  background: color-mix(in srgb, var(--warn-soft) 45%, transparent);
}
.task-cell {
  max-width: 380px;
}
.task-cell .cell-title {
  display: flex;
  flex-direction: column;
}
.tree {
  display: grid;
  grid-template-columns: 20px 1fr;
  align-items: start;
}
.story-cell {
  position: relative;
}
.story-cell .tree-body {
  margin-left: 20px;
}
/* Touches the top and the bottom of the cell, so the lines of adjacent stories join. */
.story-cell::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 39px;
  width: 2px;
  background: var(--accent);
}
.clip {
  max-width: 260px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.act {
  text-align: right;
  white-space: nowrap;
}

.stages {
  display: flex;
  gap: 3px;
  align-items: center;
  margin-bottom: 4px;
  --c: var(--info);
}
.stages-ok {
  --c: var(--ok);
}
.stages-bad {
  --c: var(--bad);
}
.stages-warn {
  --c: var(--warn);
}
.stages-muted {
  --c: var(--muted);
}
.seg {
  width: 14px;
  height: 7px;
  border-radius: 4px;
  background: var(--border);
}
.seg-past {
  background: var(--ok);
}
.seg.cur {
  width: 26px;
  background: var(--c);
}
.seg.all {
  width: 14px;
  background: var(--c);
}

@media (max-width: 760px) {
  .lanes {
    grid-template-columns: 1fr;
  }
  .lane.dim {
    display: none;
  }
  .attention-grid {
    grid-template-columns: 1fr;
  }
  .toggle {
    margin-left: 0;
  }
}
</style>
