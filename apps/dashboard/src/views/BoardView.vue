<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { RETRYABLE_STATES, STOPPABLE_STATES, TASK_STATE_INFO, type TaskDto, type TaskState } from '@ai-factory/shared';
import { api, useChanges } from '../api';
import { ago, cost, duration } from '../format';
import StateBadge from '../components/StateBadge.vue';
import PrLinks from '../components/PrLinks.vue';

type View = 'inbox' | 'table';
type Group = 'attention' | 'active' | 'done' | 'cancelled';
type Filter = 'all' | Group;

const VIEW_KEY = 'board.view';
const DONE_PREVIEW = 5;

const route = useRoute();
const router = useRouter();

const tasks = ref<TaskDto[]>([]);
const error = ref<string | null>(null);
const busy = ref<number | null>(null);
const showAllDone = ref(false);
const showCancelled = ref(false);
const filter = ref<Filter>('all');
const now = ref(Date.now());
let tick: ReturnType<typeof setInterval>;
onMounted(() => (tick = setInterval(() => (now.value = Date.now()), 1000)));
onBeforeUnmount(() => clearInterval(tick));

useChanges(['tasks'], async () => {
  try {
    tasks.value = await api.tasks();
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
});

// The view comes from the URL. Without it, the last view that the person selected.
function storedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'inbox';
  } catch {
    return 'inbox';
  }
}
const view = computed<View>(() => {
  const q = route.query.view;
  return q === 'table' || q === 'inbox' ? q : storedView();
});
function setView(v: View) {
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    /* The view then lives only in the URL. */
  }
  router.replace({ query: { ...route.query, view: v } });
}

/** The states in which the factory waits for a person. */
const ATTENTION: readonly TaskState[] = ['spec_review', 'needs_spec_change', 'failed', 'stopped'];
const GROUP_ORDER: Record<Group, number> = { attention: 0, active: 1, done: 2, cancelled: 3 };

function group(t: TaskDto): Group {
  if (ATTENTION.includes(t.state)) return 'attention';
  if (t.state === 'pr_ready') return 'done';
  if (t.state === 'cancelled') return 'cancelled';
  return 'active';
}

const byUpdated = (a: TaskDto, b: TaskDto) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
const ofGroup = (g: Group) => tasks.value.filter((t) => group(t) === g).sort(byUpdated);

const attention = computed(() => ofGroup('attention'));
const active = computed(() => ofGroup('active'));
const done = computed(() => ofGroup('done'));
const cancelled = computed(() => ofGroup('cancelled'));
const running = computed(() => active.value.filter((t) => t.activeRunStartedAt).length);

const LANES = [
  { id: 'queued', title: 'Queued', states: ['queued'] },
  { id: 'spec', title: 'Spec', states: ['spec_running'] },
  { id: 'coding', title: 'Coding', states: ['coding'] },
  { id: 'reviewing', title: 'Review & QA', states: ['reviewing'] },
] as const;
const lanes = computed(() =>
  LANES.map((l) => ({
    ...l,
    tasks: active.value.filter((t) => (l.states as readonly TaskState[]).includes(t.state)),
  })),
);

const finishedRows = computed(() => {
  const rows = showCancelled.value ? [...done.value, ...cancelled.value].sort(byUpdated) : done.value;
  return showAllDone.value ? rows : rows.slice(0, DONE_PREVIEW);
});
const finishedTotal = computed(() => done.value.length + (showCancelled.value ? cancelled.value.length : 0));

const FILTERS = computed(() => [
  { id: 'all' as const, title: 'All', n: tasks.value.length },
  { id: 'attention' as const, title: 'Needs you', n: attention.value.length },
  { id: 'active' as const, title: 'In progress', n: active.value.length },
  { id: 'done' as const, title: 'PR ready', n: done.value.length },
  { id: 'cancelled' as const, title: 'Cancelled', n: cancelled.value.length },
]);
const tableRows = computed(() =>
  tasks.value
    .filter((t) => filter.value === 'all' || group(t) === filter.value)
    .sort((a, b) => GROUP_ORDER[group(a)] - GROUP_ORDER[group(b)] || byUpdated(a, b)),
);

/** The pipeline stages that the progress bar shows. */
const STAGES = ['Queued', 'Spec', 'Spec review', 'Coding', 'Review & QA', 'PR ready'];
const STAGE_OF: Partial<Record<TaskState, number>> = {
  queued: 0,
  spec_running: 1,
  spec_review: 2,
  coding: 3,
  needs_spec_change: 3,
  reviewing: 4,
  pr_ready: 5,
};
function stage(t: TaskDto): number {
  const known = STAGE_OF[t.state];
  if (known !== undefined) return known;
  // Failed, stopped or cancelled: the step tells where the task stopped.
  const step = t.step ?? '';
  if (step.includes('review') || step.includes('qa')) return 4;
  if (step.includes('code') || step.includes('fix')) return 3;
  if (step.includes('spec')) return 1;
  return 0;
}
function stageTone(t: TaskDto): string {
  if (t.state === 'pr_ready') return 'ok';
  if (t.state === 'failed') return 'bad';
  if (ATTENTION.includes(t.state)) return 'warn';
  if (t.state === 'cancelled') return 'muted';
  return 'info';
}

/** The finished run time plus the time of the active run. */
function workMs(t: TaskDto): number {
  return t.runMs + (t.activeRunStartedAt ? now.value - Date.parse(t.activeRunStartedAt) : 0);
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
    default:
      return t.error ?? t.note ?? '';
  }
}

/** The main link of a task that waits for a person, or null. */
function reviewLink(t: TaskDto): { to: string; title: string } | null {
  if (t.state === 'spec_review') return { to: `/tasks/${t.id}#spec`, title: 'Review spec' };
  if (t.state === 'needs_spec_change') return { to: `/tasks/${t.id}#problem`, title: 'Decide' };
  return null;
}
const canRetry = (t: TaskDto) => RETRYABLE_STATES.includes(t.state);
const canStop = (t: TaskDto) => STOPPABLE_STATES.includes(t.state);

async function act(t: TaskDto, action: 'stop' | 'retry') {
  busy.value = t.id;
  try {
    await (action === 'stop' ? api.stop(t.id) : api.retry(t.id));
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <div class="page-head">
    <div class="head-left">
      <h1>Board</h1>
      <span class="sub summary">
        <b>{{ running }}</b> running · <b>{{ lanes[0]!.tasks.length }}</b> queued · <b>{{ tasks.length }}</b> tasks ·
        updates live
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

  <!-- Inbox: what waits for a person first, then the work of the agents, then the results. -->
  <template v-if="view === 'inbox'">
    <section class="block">
      <div class="block-head">
        <h2>Needs you</h2>
        <span class="badge" :class="attention.length ? 'warn' : ''">{{ attention.length }}</span>
        <span class="sub hint">The factory does not continue these tasks without a person.</span>
      </div>
      <div v-if="attention.length === 0" class="card quiet">Nothing waits for you.</div>
      <div v-else class="attention-grid">
        <article v-for="t in attention" :key="t.id" class="card attention" :class="{ failed: t.state === 'failed' }">
          <div class="row">
            <RouterLink :to="`/tasks/${t.id}`" class="mono sub">{{ t.repo }}#{{ t.issueNumber }}</RouterLink>
            <StateBadge :state="t.state" />
          </div>
          <RouterLink :to="`/tasks/${t.id}`" class="title">{{ t.title }}</RouterLink>
          <div class="detail" :class="{ bad: t.state === 'failed' }">{{ attentionText(t) }}</div>
          <div class="sub small">
            <template v-if="t.step"
              >step {{ t.step }}<template v-if="t.round > 0"> · fix round {{ t.round }}</template> ·
            </template>
            waits {{ duration(waitingMs(t)) }}
          </div>
          <div class="actions">
            <RouterLink v-if="reviewLink(t)" :to="reviewLink(t)!.to" class="button primary">{{
              reviewLink(t)!.title
            }}</RouterLink>
            <button v-if="canRetry(t)" class="primary" :disabled="busy === t.id" @click="act(t, 'retry')">Retry</button>
            <RouterLink :to="`/tasks/${t.id}`" class="button">Open log</RouterLink>
          </div>
        </article>
      </div>
    </section>

    <section class="block">
      <div class="block-head">
        <h2>In progress</h2>
        <span class="badge" :class="active.length ? 'info' : ''">{{ active.length }}</span>
      </div>
      <div v-if="active.length === 0" class="card quiet">No agent works now.</div>
      <div v-else class="card lanes">
        <div v-for="l in lanes" :key="l.id" class="lane" :class="{ dim: l.tasks.length === 0 }">
          <header><span>{{ l.title }}</span><span class="count">{{ l.tasks.length }}</span></header>
          <RouterLink v-for="t in l.tasks" :key="t.id" :to="`/tasks/${t.id}`" class="mini">
            <div class="row">
              <span class="mono sub">#{{ t.issueNumber }}</span>
              <span v-if="t.activeRunStartedAt" class="live-meta">
                <span class="dot live"></span>{{ duration(workMs(t)) }} · {{ cost(t.costUsd) }}
              </span>
              <span v-else class="sub small">{{ ago(t.updatedAt, now) }}</span>
            </div>
            <div class="mini-title">{{ t.title }}</div>
            <div v-if="t.round > 0" class="sub small">fix round {{ t.round }}</div>
          </RouterLink>
        </div>
      </div>
    </section>

    <section class="block">
      <div class="block-head">
        <h2>Done</h2>
        <span class="badge" :class="done.length ? 'ok' : ''">{{ done.length }} PR ready</span>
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
              <th>Note</th>
              <th class="num">Run time</th>
              <th class="num">Cost</th>
              <th class="num">Finished</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="t in finishedRows" :key="t.id">
              <td>
                <RouterLink :to="`/tasks/${t.id}`" class="cell-title">
                  <span class="mono sub">#{{ t.issueNumber }}</span> {{ t.title }}
                </RouterLink>
                <span v-if="t.state === 'cancelled'" class="badge">cancelled</span>
                <span v-if="!t.labelPresent" class="badge warn">label removed</span>
              </td>
              <td>
                <PrLinks v-if="t.prUrl || t.withPrs.length" :task="t" />
                <span v-else class="sub">—</span>
              </td>
              <td class="sub note-cell">{{ t.note ?? '' }}</td>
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

  <!-- Table: all tasks in one list, with the pipeline stage of each task. -->
  <template v-else>
    <div class="filters" role="group" aria-label="Filter tasks">
      <button
        v-for="f in FILTERS"
        :key="f.id"
        :class="{ on: filter === f.id }"
        :aria-pressed="filter === f.id"
        @click="filter = f.id"
      >
        {{ f.title }} <span class="n" :class="{ warn: f.id === 'attention' && f.n > 0 }">{{ f.n }}</span>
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
          <tr v-for="t in tableRows" :key="t.id" :class="{ hot: group(t) === 'attention' }">
            <td class="task-cell">
              <RouterLink :to="`/tasks/${t.id}`" class="cell-title">
                <span class="mono sub">{{ t.repo }}#{{ t.issueNumber }}</span>
                <span>{{ t.title }}</span>
              </RouterLink>
            </td>
            <td>
              <div class="stages" :class="stageTone(t)" :title="STAGES[stage(t)]">
                <span
                  v-for="(s, i) in STAGES"
                  :key="s"
                  class="seg"
                  :class="{ past: i < stage(t), cur: i === stage(t), all: t.state === 'pr_ready' }"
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
                ><span class="dot live"></span>{{ duration(workMs(t)) }}</span
              >
              <template v-else>{{ t.runMs ? duration(t.runMs) : '—' }}</template>
            </td>
            <td class="num">{{ t.costUsd ? cost(t.costUsd) : '—' }}</td>
            <td class="num sub" :title="t.updatedAt">{{ ago(t.updatedAt, now) }}</td>
            <td class="act">
              <RouterLink v-if="reviewLink(t)" :to="reviewLink(t)!.to" class="button primary small-btn">{{
                reviewLink(t)!.title
              }}</RouterLink>
              <button
                v-else-if="canRetry(t)"
                class="primary small-btn"
                :disabled="busy === t.id"
                @click="act(t, 'retry')"
              >
                Retry
              </button>
              <button v-else-if="canStop(t)" class="danger small-btn" :disabled="busy === t.id" @click="act(t, 'stop')">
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
.head-left {
  display: flex;
  align-items: baseline;
  gap: 14px;
  flex-wrap: wrap;
}
.summary b {
  color: var(--text);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.segmented,
.filters {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  background: var(--surface-2);
  border-radius: 8px;
  flex-wrap: wrap;
}
.segmented button,
.filters button {
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  padding: 5px 12px;
  font-weight: 500;
}
.segmented button:hover:not(:disabled),
.filters button:hover:not(:disabled) {
  background: transparent;
  color: var(--text);
}
.segmented button.on,
.filters button.on {
  background: var(--surface);
  border-color: var(--border);
  color: var(--text);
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
.n.warn {
  color: var(--warn);
  font-weight: 600;
}

.block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 28px;
}
.block-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.block-head h2 {
  margin: 0;
  font-size: 16px;
}
.hint {
  font-size: 13px;
}
.toggle {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  cursor: pointer;
}
.quiet {
  color: var(--muted);
  padding: 12px 16px;
}

.row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.small {
  font-size: 12.5px;
}
.bad {
  color: var(--bad);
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
.attention.failed {
  border-color: color-mix(in srgb, var(--bad) 35%, var(--border));
}
.attention .title {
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
.detail.bad {
  color: var(--bad);
}
.actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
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
.small-btn {
  padding: 3px 10px;
  font-size: 12.5px;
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

.table-box {
  padding: 0;
  overflow-x: auto;
}
.table-box table {
  min-width: 760px;
}
.table-box th,
.table-box td {
  padding: 10px 14px;
  vertical-align: middle;
}
.table-box th {
  white-space: nowrap;
}
.num {
  text-align: right;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.cell-title {
  color: var(--text);
  font-weight: 500;
  margin-right: 6px;
}
.note-cell {
  font-size: 12.5px;
  max-width: 280px;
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

.table-box table.tasks {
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
.stages.ok {
  --c: var(--ok);
}
.stages.bad {
  --c: var(--bad);
}
.stages.warn {
  --c: var(--warn);
}
.stages.muted {
  --c: var(--muted);
}
.seg {
  width: 14px;
  height: 7px;
  border-radius: 4px;
  background: var(--border);
}
.seg.past {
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
