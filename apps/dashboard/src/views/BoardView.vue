<script setup lang="ts">
import { computed, ref } from 'vue';
import type { TableColumn } from '@nuxt/ui';
import {
  DONE_STATES,
  issueLabel,
  RETRYABLE_STATES,
  STOPPABLE_STATES,
  TASK_STAGES,
  type TaskDto,
} from '@ai-factory/shared';
import { api } from '../api';
import { canApprove } from '../auth';
import { useBoardFilters } from '../composables/useBoardFilters';
import { useBoardRows } from '../composables/useBoardRows';
import { useEpicOpen } from '../composables/useEpicOpen';
import { useMe } from '../composables/useMe';
import { useNow } from '../composables/useNow';
import { attentionText, BOARD_PAGE_SIZE, reviewLink } from '../board';
import { stage, stagePartTone } from '../stage';
import { epicMark, storyLabel } from '../epic';
import { ago, cost, duration, stateNote, taskWorkMs } from '../format';
import StateBadge from '../components/StateBadge.vue';
import PrLinks from '../components/PrLinks.vue';
import EpicToggle from '../components/EpicToggle.vue';
import EpicSummary from '../components/EpicSummary.vue';

const filters = useBoardFilters();
const { searchInput, repoItems, repoModel, filterModel, filtered, clearFilters } = filters;
const { isOpen, toggleEpic } = useEpicOpen();
const {
  finished,
  attention,
  queued,
  running,
  tabs: FILTERS,
  rowCount,
  pageModel,
  tableRows,
  busy,
  error,
  run,
} = useBoardRows(filters, isOpen);
const actingId = ref<number | null>(null);
const now = useNow();

function segClass(t: TaskDto, i: number): string {
  const width = !DONE_STATES.includes(t.state) && i === stage(t) ? 'w-[26px]' : 'w-3.5';
  return `${width} ${stagePartTone(t, i)}`;
}

function waitingMs(t: TaskDto): number {
  return now.value - Date.parse(t.updatedAt);
}

const attentionRows = computed(() => attention.value.map((t) => ({ t, link: reviewLink(t) })));
const tableRowLinks = computed(() => tableRows.value.map((line) => ({ ...line, link: reviewLink(line.t) })));
type TableLine = (typeof tableRowLinks.value)[number];

const right = { th: 'text-right', td: 'text-right tabular-nums whitespace-nowrap' };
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
      <b class="font-semibold text-default tabular-nums">{{ finished.total }}</b> tasks · updates live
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
              <span v-if="t.tracker === 'github'" class="truncate">{{ t.repo }}</span
              ><span class="shrink-0">{{ issueLabel(t, false) }}</span>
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

  <div class="mb-3 flex flex-wrap items-center gap-2.5">
    <UTabs
      v-model="filterModel"
      :items="FILTERS"
      :content="false"
      size="sm"
      aria-label="Filter tasks"
      :ui="{ list: 'w-fit max-w-full overflow-x-auto' }"
    />
    <UInput
      v-model="searchInput"
      icon="i-lucide-search"
      placeholder="Repository, #issue or title"
      size="sm"
      class="w-64"
      aria-label="Search tasks"
      :ui="{ trailing: 'pe-1' }"
    >
      <template v-if="searchInput" #trailing>
        <UButton
          color="neutral"
          variant="link"
          size="xs"
          icon="i-lucide-x"
          aria-label="Clear the search"
          @click="searchInput = ''"
        />
      </template>
    </UInput>
    <USelectMenu
      v-model="repoModel"
      :items="repoItems"
      value-key="value"
      size="sm"
      class="w-56"
      aria-label="Repository"
      :search-input="{ placeholder: 'Find a repository' }"
    />
  </div>
  <UCard :ui="{ body: 'p-0 sm:p-0' }">
    <UTable
      :data="tableRowLinks"
      :columns="columns"
      :get-row-id="(r: TableLine) => String(r.t.id)"
      :ui="{
        base: 'w-full min-w-[1000px]',
        th: 'px-3.5 py-2.5 text-xs text-muted whitespace-nowrap',
        td: 'px-3.5 py-2.5 align-middle text-default',
      }"
    >
      <template #empty>
        <div v-if="filtered" class="flex flex-col items-center gap-2">
          <span>No tasks match the filters.</span>
          <UButton size="xs" color="neutral" variant="outline" label="Clear filters" @click="clearFilters" />
        </div>
        <template v-else>No tasks.</template>
      </template>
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
              <span class="font-mono text-xs text-muted">{{ story ? storyLabel(t) : issueLabel(t) }}</span>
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
        <UTooltip :text="TASK_STAGES[stage(t)]">
          <div class="mb-1 flex w-fit items-center gap-[3px]">
            <span v-for="(s, i) in TASK_STAGES" :key="s" class="h-[7px]" :class="segClass(t, i)"></span>
          </div>
        </UTooltip>
        <div class="text-xs text-muted">
          {{ stage(t) + 1 }} of {{ TASK_STAGES.length }} · {{ TASK_STAGES[stage(t)] }}
        </div>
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
          t.totalCostUsd ? cost(t.totalCostUsd) : '—'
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
  <div v-if="rowCount > BOARD_PAGE_SIZE" class="mt-3 flex justify-end">
    <UPagination
      v-model:page="pageModel"
      :total="rowCount"
      :items-per-page="BOARD_PAGE_SIZE"
      :sibling-count="1"
      show-edges
      size="sm"
    />
  </div>
</template>
