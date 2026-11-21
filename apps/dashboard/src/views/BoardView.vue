<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { TableColumn } from '@nuxt/ui';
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

// The stories are flat lines, not getSubRows of UTable: an expanded UTable row adds an empty <tr> after it,
// and the open state comes from localStorage and the clicks, not from the table state.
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
const FILTERS = computed(() =>
  [
    { value: 'all' as const, label: 'All', n: tasks.value.length - attention.value.length },
    { value: 'active' as const, label: 'In progress', n: active.value.length },
    { value: 'done' as const, label: 'Done', n: done.value.length },
    { value: 'cancelled' as const, label: 'Cancelled', n: cancelled.value.length },
  ].map(({ n, ...f }) => ({ ...f, badge: { label: String(n), color: 'neutral' as const, variant: 'soft' as const } })),
);
const filterModel = computed({
  get: () => filter.value,
  set: (v: string | number) => {
    filter.value = v as Filter;
  },
});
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
  if (DONE_STATES.includes(t.state)) return 'bg-success';
  if (t.state === 'failed') return 'bg-error';
  if (NEEDS_PERSON_STATES.includes(t.state)) return 'bg-warning';
  if (t.state === 'cancelled') return 'bg-(--ui-text-muted)';
  return 'bg-info';
}
function segClass(t: TaskDto, i: number): string {
  if (DONE_STATES.includes(t.state)) return `w-3.5 ${stageTone(t)}`;
  if (i === stage(t)) return `w-[26px] ${stageTone(t)}`;
  return i < stage(t) ? 'w-3.5 bg-success' : 'w-3.5 bg-(--ui-border)';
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
type TableLine = (typeof tableRowLinks.value)[number];

// The default tooltip is one line with an ellipsis; a long text must show in full.
const right = { th: 'text-right', td: 'text-right tabular-nums whitespace-nowrap' };
// The line of a story touches the top and the bottom of the cell, so the lines of adjacent stories join.
const storyLine = 'relative before:absolute before:inset-y-0 before:left-[39px] before:w-0.5 before:bg-primary';
const columns: TableColumn<TableLine>[] = [
  {
    id: 'task',
    header: 'Task',
    meta: { class: { td: (cell) => `max-w-[380px] whitespace-normal ${cell.row.original.story ? storyLine : ''}` } },
  },
  { id: 'pipeline', header: 'Pipeline' },
  { id: 'state', header: 'State' },
  { id: 'runTime', header: 'Run time', meta: { class: right } },
  { id: 'cost', header: 'Cost', meta: { class: right } },
  { id: 'updated', header: 'Updated', meta: { class: { ...right, td: `${right.td} text-muted` } } },
  { id: 'act', header: '', meta: { class: right } },
];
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
  <div class="mb-4 flex flex-wrap items-baseline gap-3.5">
    <h1 class="text-xl font-semibold text-highlighted">Board</h1>
    <span class="text-muted">
      <b class="font-semibold text-default tabular-nums">{{ running }}</b> running ·
      <b class="font-semibold text-default tabular-nums">{{ queued }}</b> queued ·
      <b class="font-semibold text-default tabular-nums">{{ tasks.length }}</b> tasks · updates live
    </span>
  </div>
  <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mb-4" />

  <section v-if="attention.length" class="mb-3.5" aria-label="Needs you">
    <div class="mb-2.5 flex items-center gap-2.5">
      <h2 class="text-base font-semibold text-highlighted">Needs you</h2>
      <UBadge color="warning" variant="subtle" :label="String(attention.length)" />
    </div>
    <div class="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-2">
      <UCard
        v-for="{ t, link } in attentionRows"
        :key="t.id"
        :ui="{ root: 'min-w-0', body: 'flex flex-col gap-1 p-3 sm:p-3' }"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="flex min-w-0 font-mono text-xs text-muted">
              <span class="truncate">{{ t.repo }}</span><span class="shrink-0">#{{ t.issueNumber }}</span>
            </span>
            <UBadge v-if="epicMark(t)" color="secondary" variant="subtle" class="shrink-0 font-mono" size="sm">
              {{ epicMark(t) }}
            </UBadge>
          </span>
          <StateBadge :state="t.state" />
        </div>
        <UTooltip :text="t.title">
          <RouterLink :to="`/tasks/${t.id}`" class="truncate font-semibold text-default">{{ t.title }}</RouterLink>
        </UTooltip>
        <UTooltip :text="attentionText(t)" :disabled="!attentionText(t)">
          <div class="truncate text-xs" :class="t.state === 'failed' ? 'text-error' : 'text-muted'">
            {{ attentionText(t) }}
          </div>
        </UTooltip>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-muted">waits {{ duration(waitingMs(t)) }}</span>
          <span class="flex gap-1.5">
            <UButton :to="`/tasks/${t.id}`" color="neutral" variant="outline" size="xs" label="Log" />
            <UButton v-if="link" :to="link.to" size="xs" :label="link.title" />
            <UButton
              v-else-if="canRetry(t)"
              size="xs"
              label="Retry"
              :loading="busy && actingId === t.id"
              @click="act(t, 'retry')"
            />
          </span>
        </div>
      </UCard>
    </div>
  </section>

  <UTabs
    v-model="filterModel"
    :items="FILTERS"
    :content="false"
    size="sm"
    aria-label="Filter tasks"
    class="mb-3"
    :ui="{ list: 'w-fit max-w-full overflow-x-auto' }"
  />
  <UCard :ui="{ body: 'p-0 sm:p-0' }">
    <UTable
      :data="tableRowLinks"
      :columns="columns"
      :get-row-id="(r) => String(r.t.id)"
      empty="No tasks."
      :ui="{
        base: 'w-full min-w-[1000px]',
        th: 'px-3.5 py-2.5 text-xs text-muted whitespace-nowrap',
        td: 'px-3.5 py-2.5 align-middle text-default',
      }"
    >
      <template
        #task-cell="{
          row: {
            original: { t, epic, story },
          },
        }"
      >
        <div class="grid grid-cols-[20px_1fr] items-start">
          <span><EpicToggle v-if="epic" :open="epic.open" @toggle="toggleEpic(t, epic.all)" /></span>
          <div :class="{ 'ml-5': story }">
            <RouterLink :to="`/tasks/${t.id}`" class="mr-1.5 flex flex-col font-medium text-default">
              <span class="font-mono text-xs text-muted">{{
                story ? storyLabel(t) : `${t.repo}#${t.issueNumber}`
              }}</span>
              <span>{{ t.title }}</span>
            </RouterLink>
            <UBadge
              v-if="!epic && !story && epicMark(t)"
              color="secondary"
              variant="subtle"
              size="sm"
              class="font-mono"
            >
              {{ epicMark(t) }}
            </UBadge>
            <EpicSummary v-if="epic" :all="epic.all" />
          </div>
        </div>
      </template>
      <template
        #pipeline-cell="{
          row: {
            original: { t },
          },
        }"
      >
        <UTooltip :text="STAGES[stage(t)]">
          <div class="mb-1 flex w-fit items-center gap-[3px]">
            <span v-for="(s, i) in STAGES" :key="s" class="h-[7px]" :class="segClass(t, i)"></span>
          </div>
        </UTooltip>
        <div class="text-xs text-muted">{{ stage(t) + 1 }} of {{ STAGES.length }} · {{ STAGES[stage(t)] }}</div>
      </template>
      <template
        #state-cell="{
          row: {
            original: { t },
          },
        }"
      >
        <span class="inline-flex items-center gap-1.5">
          <StateBadge :state="t.state" />
          <UTooltip v-if="stateNote(t.state, t.note)" :text="stateNote(t.state, t.note) ?? undefined">
            <UButton
              icon="i-lucide-info"
              color="neutral"
              variant="link"
              size="xs"
              square
              class="cursor-help p-0 text-muted"
              :aria-label="stateNote(t.state, t.note) ?? undefined"
            />
          </UTooltip>
        </span>
        <UTooltip v-if="t.state === 'failed' && t.error" :text="t.error">
          <div class="max-w-[260px] truncate text-xs text-error">{{ t.error }}</div>
        </UTooltip>
        <div v-else-if="t.round > 0" class="text-xs text-muted">fix round {{ t.round }}</div>
        <div v-if="!t.labelPresent" class="text-xs text-warning">label removed</div>
      </template>
      <template
        #runTime-cell="{
          row: {
            original: { t },
          },
        }"
      >
        <span v-if="t.activeRunStartedAt" class="inline-flex items-center gap-1.5 text-xs text-info"
          ><span class="size-1.5 animate-pulse rounded-full bg-current"></span>{{ duration(taskWorkMs(t, now)) }}</span
        >
        <template v-else>{{ t.runMs ? duration(t.runMs) : '—' }}</template>
      </template>
      <template
        #cost-cell="{
          row: {
            original: { t },
          },
        }"
        >{{
          t.costUsd ? cost(t.costUsd) : '—'
        }}</template
      >
      <template
        #updated-cell="{
          row: {
            original: { t },
          },
        }"
      >
        <UTooltip :text="t.updatedAt">
          <span>{{ ago(t.updatedAt, now) }}</span>
        </UTooltip>
      </template>
      <template
        #act-cell="{
          row: {
            original: { t, link },
          },
        }"
      >
        <UButton v-if="link" :to="link.to" size="xs" :label="link.title" />
        <UButton
          v-else-if="canRetry(t)"
          size="xs"
          label="Retry"
          :loading="busy && actingId === t.id"
          @click="act(t, 'retry')"
        />
        <UButton
          v-else-if="canStop(t)"
          size="xs"
          color="error"
          label="Stop"
          :loading="busy && actingId === t.id"
          @click="act(t, 'stop')"
        />
        <PrLinks v-else-if="t.prUrl || t.withPrs.length" :task="t" buttons />
      </template>
    </UTable>
  </UCard>
</template>
