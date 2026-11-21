<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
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

type Group = 'attention' | 'active' | 'done' | 'cancelled';
type Filter = 'all' | Exclude<Group, 'attention'>;

const tasks = ref<TaskDto[]>([]);
const { busy, error, run, load } = useAsyncAction();
const actingId = ref<number | null>(null);
const filter = ref<Filter>('all');
const now = useNow();

useChanges(['tasks'], () =>
  load(async () => {
    tasks.value = await api.tasks();
  }),
);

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

// The "Needs you" tasks are only in the cards above the table.
const FILTERS = computed(() => [
  { id: 'all' as const, title: 'All', n: tasks.value.length - attention.value.length },
  { id: 'active' as const, title: 'In progress', n: active.value.length },
  { id: 'done' as const, title: 'Done', n: done.value.length },
  { id: 'cancelled' as const, title: 'Cancelled', n: cancelled.value.length },
]);
const rank = (t: TaskDto) => GROUP_ORDER[group(t)];
const tableRows = computed(() =>
  lines(
    groupRows(
      tasks.value,
      (t) => group(t) !== 'attention' && (filter.value === 'all' || group(t) === filter.value),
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
  </div>
  <p v-if="error" class="error-box">{{ error }}</p>

  <section v-if="attention.length" class="needs" aria-label="Needs you">
    <div class="block-head">
      <h2>Needs you</h2>
      <span class="badge warn">{{ attention.length }}</span>
    </div>
    <div class="need-grid">
      <article v-for="{ t, link } in attentionRows" :key="t.id" class="card need">
        <div class="spread">
          <span class="need-ref">
            <span class="mono sub need-repo">{{ t.repo }}</span
            ><span class="mono sub need-num">#{{ t.issueNumber }}</span>
            <span v-if="epicMark(t)" class="badge epic-mark">{{ epicMark(t) }}</span>
          </span>
          <StateBadge :state="t.state" />
        </div>
        <RouterLink :to="`/tasks/${t.id}`" class="need-title" :title="t.title">{{ t.title }}</RouterLink>
        <div class="need-detail" :class="{ 'need-failed': t.state === 'failed' }" :title="attentionText(t)">
          {{ attentionText(t) }}
        </div>
        <div class="spread">
          <span class="sub small">waits {{ duration(waitingMs(t)) }}</span>
          <span class="row">
            <RouterLink :to="`/tasks/${t.id}`" class="button small-btn">Log</RouterLink>
            <RouterLink v-if="link" :to="link.to" class="button primary small-btn">{{ link.title }}</RouterLink>
            <button
              v-else-if="canRetry(t)"
              class="primary small-btn"
              :disabled="busy && actingId === t.id"
              @click="act(t, 'retry')"
            >
              Retry
            </button>
          </span>
        </div>
      </article>
    </div>
  </section>
  <div class="segmented filters" role="group" aria-label="Filter tasks">
    <button
      v-for="f in FILTERS"
      :key="f.id"
      :class="{ on: filter === f.id }"
      :aria-pressed="filter === f.id"
      @click="filter = f.id"
    >
      {{ f.title }} <span class="n">{{ f.n }}</span>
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
        <tr v-for="{ t, link, epic, story } in tableRowLinks" :key="t.id" :class="{ 'story-row': story }">
          <td :class="['task-cell', { 'story-cell': story }]">
            <div class="tree">
              <span class="gutter"><EpicToggle v-if="epic" :open="epic.open" @toggle="toggleEpic(t, epic.all)" /></span>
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
            <span class="state-cell" :title="stateNote(t.state, t.note) ?? undefined">
              <StateBadge :state="t.state" />
              <span
                v-if="stateNote(t.state, t.note)"
                class="info-mark"
                :aria-label="stateNote(t.state, t.note) ?? undefined"
                >ⓘ</span
              >
            </span>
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

<style scoped>
.summary b {
  color: var(--text);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.needs {
  margin-bottom: 14px;
}
.need-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 8px;
}
.need {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  min-width: 0;
}
.need-num {
  margin-left: -6px;
  flex: none;
}
.need-ref {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
}
.need-repo,
.need-title,
.need-detail {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.need-title {
  font-weight: 600;
  color: var(--text);
}
.need-detail {
  font-size: 12px;
  color: var(--muted);
}
.need-detail.need-failed {
  color: var(--bad);
}
.info-mark {
  margin-left: 6px;
  color: var(--muted);
  cursor: help;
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

.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 6px 14px;
  border-radius: var(--radius);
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
  color: var(--on-accent);
}
.button.primary:hover {
  filter: brightness(1.1);
  background: var(--accent);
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

table.tasks {
  min-width: 1000px;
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
  border-radius: var(--radius);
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
</style>
