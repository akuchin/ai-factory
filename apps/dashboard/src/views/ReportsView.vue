<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { TableColumn } from '@nuxt/ui';
import { useRoute, useRouter } from 'vue-router';
import {
  DEFAULT_REPORT_FROM,
  REWORK_CAUSES,
  REWORK_CAUSE_TITLES,
  SPEC_APPROVAL_KINDS,
  SPEC_APPROVAL_TITLES,
  parsePeriod,
  type ClosedPrRow,
  type FlowReportDto,
  type LeadTimeRow,
  type ReportTaskRef,
  type ReworkRow,
  type TimeStats,
} from '@ai-factory/shared';
import { api, useChanges } from '../api';
import { useAsyncAction } from '../composables/useAsyncAction';
import { countOrDash, date, dateTime, duration, specApprovalShort } from '../format';

/** Times show the median and the maximum, not the average. */
const PRESETS = ['-7 days', DEFAULT_REPORT_FROM, '-3 months'];

const route = useRoute();
const router = useRouter();
const repos = ref<string[]>([]);
const report = ref<FlowReportDto | null>(null);
const { busy: loading, error, run } = useAsyncAction();

const q = (k: string) => (typeof route.query[k] === 'string' ? (route.query[k] as string) : '');
const repo = computed(() => q('repo') || null);
const fromText = computed(() => (route.query.from === undefined ? DEFAULT_REPORT_FROM : q('from')));
const toText = computed(() => q('to'));

// They go to the URL on Enter, on a change of focus, or with a preset.
const fromInput = ref(fromText.value);
const toInput = ref(toText.value);
watch(fromText, (v) => (fromInput.value = v));
watch(toText, (v) => (toInput.value = v));

const period = computed(() => parsePeriod(fromText.value, toText.value));
const periodError = computed(() => (period.value.ok ? null : period.value.error));

function setQuery(patch: Record<string, string | null>) {
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...route.query, ...patch })) if (typeof v === 'string' && v !== '') next[k] = v;
  void router.replace({ query: next });
}
const applyPeriod = () => setQuery({ from: fromInput.value.trim(), to: toInput.value.trim() || null });
const preset = (p: string) => setQuery({ from: p, to: null });

async function load() {
  // The period is parsed again on each load: "-14 days" moves with the time.
  const p = parsePeriod(fromText.value, toText.value);
  if (!p.ok) return;
  await run(async () => {
    report.value = await api.flowReport({ repo: repo.value, from: p.from.toISOString(), to: p.to.toISOString() });
  });
}
useChanges(['tasks'], load);
watch(() => [repo.value, fromText.value, toText.value], load);
void api
  .repositories()
  .then((list) => (repos.value = list.map((r) => r.repo)))
  .catch(() => undefined);

const longestWait = computed(() => report.value?.specReview.waitingNow[0]?.waitMs ?? 0);
const autoApprovals = computed(() => {
  const a = report.value?.automation.specApprovals;
  return a ? a.auto + a.no_questions + a.timeout : 0;
});
const autoApprovalShare = computed(() => {
  const n = report.value?.leadTime.rows.length ?? 0;
  return n ? `${Math.round((autoApprovals.value / n) * 100)}%` : '—';
});
const durationOrDash = (v: number | null) => (v === null ? '—' : duration(v));
const taskName = (t: ReportTaskRef) => (repo.value ? `#${t.issueNumber}` : `${t.repo}#${t.issueNumber}`);

const logStartsLate = computed(() => {
  const r = report.value;
  return r?.stateLogSince ? Date.parse(r.stateLogSince) > Date.parse(r.from) : r !== null;
});
const statRows = (s: TimeStats) => [
  { label: 'Median', value: durationOrDash(s.medianMs) },
  { label: 'Maximum', value: durationOrDash(s.maxMs) },
];

type WaitRow = FlowReportDto['specReview']['waitingNow'][number];
const NUM = { class: { th: 'text-right', td: 'text-right tabular-nums' } };
const NUM_MUTED = { class: { th: 'text-right', td: 'text-right tabular-nums text-muted' } };
const DATE = { class: { td: 'whitespace-nowrap text-muted' } };
const TASK = { class: { td: 'min-w-60 whitespace-normal' } };
const PERIOD_FIELD = { root: 'flex items-center gap-1.5', label: 'font-normal text-muted' };
const leadColumns: TableColumn<LeadTimeRow>[] = [
  { id: 'task', header: 'Task', meta: TASK },
  { id: 'pr', header: 'PR' },
  { id: 'labeledAt', header: 'Labeled', cell: ({ row }) => date(row.original.labeledAt), meta: DATE },
  { id: 'mergedAt', header: 'Merged', cell: ({ row }) => date(row.original.mergedAt), meta: DATE },
  { id: 'leadMs', header: 'Lead time', cell: ({ row }) => durationOrDash(row.original.leadMs), meta: NUM },
  { id: 'toPrMs', header: 'Label → PR ready', cell: ({ row }) => durationOrDash(row.original.toPrMs), meta: NUM_MUTED },
  {
    id: 'prWaitMs',
    header: 'PR ready → merge',
    cell: ({ row }) => durationOrDash(row.original.prWaitMs),
    meta: NUM_MUTED,
  },
  {
    id: 'prRounds',
    header: 'PR rounds',
    cell: ({ row }) => countOrDash(row.original.prRounds),
    meta: {
      class: {
        th: 'text-right',
        td: (cell) => `text-right tabular-nums${cell.row.original.prRounds ? '' : ' text-muted'}`,
      },
    },
  },
  {
    id: 'specApprovedBy',
    header: 'Spec approval',
    cell: ({ row }) => specApprovalShort(row.original.specApprovedBy),
    meta: DATE,
  },
];
const closedColumns: TableColumn<ClosedPrRow>[] = [
  { id: 'task', header: 'Closed with no merge', meta: TASK },
  { id: 'pr', header: 'PR' },
  { id: 'closedAt', header: 'Closed', cell: ({ row }) => date(row.original.closedAt), meta: DATE },
];
const waitColumns: TableColumn<WaitRow>[] = [
  { id: 'task', header: 'Waits now', meta: TASK },
  { id: 'since', header: 'Since', cell: ({ row }) => dateTime(row.original.since), meta: DATE },
  { id: 'waitMs', header: 'Wait', cell: ({ row }) => durationOrDash(row.original.waitMs), meta: NUM },
];
const reworkColumns: TableColumn<ReworkRow>[] = [
  { id: 'task', header: 'Task', meta: TASK },
  ...REWORK_CAUSES.map(
    (c): TableColumn<ReworkRow> => ({
      id: c,
      header: REWORK_CAUSE_TITLES[c],
      cell: ({ row }) => row.original.counts[c],
      meta: {
        class: {
          th: 'text-right',
          td: (cell) => `text-right tabular-nums${cell.row.original.counts[c] ? '' : ' text-muted'}`,
        },
      },
    }),
  ),
  {
    id: 'total',
    header: 'Total',
    cell: ({ row }) => row.original.total,
    meta: { class: { th: 'text-right', td: 'text-right tabular-nums font-bold' } },
  },
];
</script>

<template>
  <div class="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
    <h1 class="text-xl font-semibold">Reports</h1>
    <span class="text-muted">Process facts of the factory. Times show the median and the maximum.</span>
  </div>

  <UCard class="mb-5" :ui="{ body: 'flex flex-col gap-2.5 sm:p-4' }">
    <UFieldGroup class="flex-wrap self-start" role="group" aria-label="Repository">
      <UButton
        :color="repo ? 'neutral' : 'primary'"
        :variant="repo ? 'outline' : 'solid'"
        :aria-pressed="!repo"
        label="All repositories"
        @click="setQuery({ repo: null })"
      />
      <UButton
        v-for="r in repos"
        :key="r"
        :color="repo === r ? 'primary' : 'neutral'"
        :variant="repo === r ? 'solid' : 'outline'"
        :aria-pressed="repo === r"
        :label="r"
        @click="setQuery({ repo: r })"
      />
    </UFieldGroup>
    <form class="flex flex-wrap items-center gap-3" @submit.prevent="applyPeriod">
      <UFormField label="From" orientation="horizontal" :ui="PERIOD_FIELD">
        <UInput v-model="fromInput" placeholder="-14 days or 2026-11-01" class="w-48" @change="applyPeriod" />
      </UFormField>
      <UFormField label="To" orientation="horizontal" :ui="PERIOD_FIELD">
        <UInput v-model="toInput" placeholder="now" class="w-48" @change="applyPeriod" />
      </UFormField>
      <UFieldGroup class="self-start">
        <UButton
          v-for="p in PRESETS"
          :key="p"
          type="button"
          :color="fromText === p && !toText ? 'primary' : 'neutral'"
          :variant="fromText === p && !toText ? 'solid' : 'outline'"
          :aria-pressed="fromText === p && !toText"
          :label="p.replace('-', 'Last ')"
          @click="preset(p)"
        />
      </UFieldGroup>
    </form>
    <div class="text-xs text-muted">
      <template v-if="period.ok"
        >{{ dateTime(period.from.toISOString()) }} → {{ toText ? dateTime(period.to.toISOString()) : 'now' }}</template
      >
      <span v-else class="text-error">{{ periodError }}</span>
    </div>
  </UCard>

  <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mb-4" />
  <UAlert v-if="report && logStartsLate" color="info" variant="subtle" icon="i-lucide-info" class="mb-4">
    <template #title>
      <template v-if="report.stateLogSince">
        The state log starts on {{ dateTime(report.stateLogSince) }}. The spec review wait and the spec rework have no
        data before this time.
      </template>
      <template v-else>The state log is empty. The spec review wait and the spec rework have no data yet.</template>
    </template>
  </UAlert>

  <template v-if="report">
    <section class="mb-7 flex flex-col gap-2.5">
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 class="text-[15px] font-semibold">Lead time</h2>
        <span class="text-xs text-muted"
          >From the label <code>factory</code> to the merge of the PR. Only the PRs that merged in the period.</span
        >
      </div>
      <UCard :ui="{ body: 'p-0 sm:p-0' }">
        <div class="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-px bg-(--ui-border)">
          <div class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">Merged PRs</div>
            <div class="text-[22px] font-semibold tabular-nums">{{ report.leadTime.stats.count }}</div>
          </div>
          <div
            v-for="s in statRows(report.leadTime.stats)"
            :key="s.label"
            class="flex flex-col gap-0.5 bg-default px-3.5 py-3"
          >
            <div class="text-xs font-semibold text-muted">{{ s.label }} lead time</div>
            <div class="text-[22px] font-semibold tabular-nums">{{ s.value }}</div>
          </div>
          <div class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">Label → PR ready</div>
            <div class="text-lg font-semibold tabular-nums">{{ durationOrDash(report.leadTime.toPr.medianMs) }}</div>
            <div class="text-xs text-muted">max {{ durationOrDash(report.leadTime.toPr.maxMs) }}</div>
          </div>
          <div class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">PR ready → merge</div>
            <div class="text-lg font-semibold tabular-nums">{{ durationOrDash(report.leadTime.prWait.medianMs) }}</div>
            <div class="text-xs text-muted">max {{ durationOrDash(report.leadTime.prWait.maxMs) }}</div>
          </div>
          <div class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">Closed with no merge</div>
            <div
              class="text-[22px] font-semibold tabular-nums"
              :class="{ 'text-warning': report.leadTime.closedUnmerged.length }"
            >
              {{ report.leadTime.closedUnmerged.length }}
            </div>
            <div class="text-xs text-muted">not in the lead time</div>
          </div>
          <div class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">Open PRs now</div>
            <div class="text-[22px] font-semibold tabular-nums">{{ report.leadTime.openPrs }}</div>
            <div class="text-xs text-muted">the factory follows them</div>
          </div>
        </div>
      </UCard>
      <UCard v-if="report.leadTime.rows.length" :ui="{ body: 'p-0 sm:p-0' }">
        <UTable :data="report.leadTime.rows" :columns="leadColumns">
          <template #task-cell="{ row }">
            <RouterLink :to="`/tasks/${row.original.taskId}`" class="font-mono text-primary hover:underline">{{
              taskName(row.original)
            }}</RouterLink>
            <span class="ml-1.5">{{ row.original.title }}</span>
          </template>
          <template #pr-cell="{ row }">
            <a
              v-if="row.original.prUrl"
              :href="row.original.prUrl"
              target="_blank"
              rel="noopener"
              class="font-mono text-primary hover:underline"
              >#{{ row.original.prNumber }}</a
            >
          </template>
        </UTable>
      </UCard>
      <p v-else class="text-sm text-muted">No PR merged in the period.</p>
      <UCard v-if="report.leadTime.closedUnmerged.length" :ui="{ body: 'p-0 sm:p-0' }">
        <UTable :data="report.leadTime.closedUnmerged" :columns="closedColumns">
          <template #task-cell="{ row }">
            <RouterLink :to="`/tasks/${row.original.taskId}`" class="font-mono text-primary hover:underline">{{
              taskName(row.original)
            }}</RouterLink>
            <span class="ml-1.5">{{ row.original.title }}</span>
          </template>
          <template #pr-cell="{ row }">
            <a
              v-if="row.original.prUrl"
              :href="row.original.prUrl"
              target="_blank"
              rel="noopener"
              class="font-mono text-primary hover:underline"
              >#{{ row.original.prNumber }}</a
            >
          </template>
        </UTable>
      </UCard>
    </section>

    <section class="mb-7 flex flex-col gap-2.5">
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 class="text-[15px] font-semibold">Work with no person</h2>
        <span class="text-xs text-muted"
          >The tasks of the lead time: how their last spec was approved, and the PR rounds after "Request
          changes".</span
        >
      </div>
      <UCard :ui="{ body: 'p-0 sm:p-0' }">
        <div class="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-px bg-(--ui-border)">
          <div class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">Automatic spec approvals</div>
            <div class="text-[22px] font-semibold tabular-nums">{{ autoApprovalShare }}</div>
            <div class="text-xs text-muted">
              {{ autoApprovals }} of {{ report.leadTime.rows.length
              }}<template v-if="report.automation.specApprovals.unknown">
                · {{ report.automation.specApprovals.unknown }} not known</template
              >
            </div>
          </div>
          <div v-for="k in SPEC_APPROVAL_KINDS" :key="k" class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">{{ SPEC_APPROVAL_TITLES[k].title }}</div>
            <div class="text-[22px] font-semibold tabular-nums">{{ report.automation.specApprovals[k] }}</div>
          </div>
          <div class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">PR rounds per task</div>
            <div class="text-lg font-semibold tabular-nums">{{ report.automation.prRounds.median ?? '—' }}</div>
            <div class="text-xs text-muted">max {{ report.automation.prRounds.max ?? '—' }}</div>
          </div>
          <div class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">Tasks with PR rounds</div>
            <div class="text-[22px] font-semibold tabular-nums">{{ report.automation.prRounds.tasksWithRounds }}</div>
          </div>
        </div>
      </UCard>
    </section>

    <section class="mb-7 flex flex-col gap-2.5">
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 class="text-[15px] font-semibold">Spec review wait</h2>
        <span class="text-xs text-muted"
          >The time that a spec waits in "Spec review" for a person. Only the waits that ended in the period.</span
        >
      </div>
      <UCard :ui="{ body: 'p-0 sm:p-0' }">
        <div class="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-px bg-(--ui-border)">
          <div class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">Reviews</div>
            <div class="text-[22px] font-semibold tabular-nums">{{ report.specReview.stats.count }}</div>
          </div>
          <div
            v-for="s in statRows(report.specReview.stats)"
            :key="s.label"
            class="flex flex-col gap-0.5 bg-default px-3.5 py-3"
          >
            <div class="text-xs font-semibold text-muted">{{ s.label }} wait</div>
            <div class="text-[22px] font-semibold tabular-nums">{{ s.value }}</div>
          </div>
          <div class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">Waiting now</div>
            <div
              class="text-[22px] font-semibold tabular-nums"
              :class="{ 'text-warning': report.specReview.waitingNow.length }"
            >
              {{ report.specReview.waitingNow.length }}
            </div>
            <div v-if="report.specReview.waitingNow.length" class="text-xs text-muted">
              longest {{ durationOrDash(longestWait) }}
            </div>
          </div>
        </div>
      </UCard>
      <UCard v-if="report.specReview.waitingNow.length" :ui="{ body: 'p-0 sm:p-0' }">
        <UTable :data="report.specReview.waitingNow" :columns="waitColumns">
          <template #task-cell="{ row }">
            <RouterLink :to="`/tasks/${row.original.taskId}`" class="font-mono text-primary hover:underline">{{
              taskName(row.original)
            }}</RouterLink>
            <span class="ml-1.5">{{ row.original.title }}</span>
          </template>
        </UTable>
      </UCard>
    </section>

    <section class="mb-7 flex flex-col gap-2.5">
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 class="text-[15px] font-semibold">Spec rework</h2>
        <span class="text-xs text-muted"
          >New spec runs in the period, by cause. The first spec run of a task is not rework.</span
        >
      </div>
      <UCard :ui="{ body: 'p-0 sm:p-0' }">
        <div class="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-px bg-(--ui-border)">
          <div class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">Tasks with spec runs</div>
            <div class="text-[22px] font-semibold tabular-nums">{{ report.rework.tasksWithSpecRuns }}</div>
            <div class="text-xs text-muted">{{ report.rework.rows.length }} with rework</div>
          </div>
          <div v-for="c in REWORK_CAUSES" :key="c" class="flex flex-col gap-0.5 bg-default px-3.5 py-3">
            <div class="text-xs font-semibold text-muted">{{ REWORK_CAUSE_TITLES[c] }}</div>
            <div class="text-[22px] font-semibold tabular-nums">{{ report.rework.totals[c] }}</div>
          </div>
        </div>
      </UCard>
      <UCard v-if="report.rework.rows.length" :ui="{ body: 'p-0 sm:p-0' }">
        <UTable :data="report.rework.rows" :columns="reworkColumns">
          <template #task-cell="{ row }">
            <RouterLink :to="`/tasks/${row.original.taskId}`" class="font-mono text-primary hover:underline">{{
              taskName(row.original)
            }}</RouterLink>
            <span class="ml-1.5">{{ row.original.title }}</span>
          </template>
        </UTable>
      </UCard>
      <p v-else class="text-sm text-muted">No spec rework in the period.</p>
    </section>
  </template>
  <UCard v-else-if="loading" class="text-muted">Loading…</UCard>
</template>
