<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  FIX_ROUND_CAUSES,
  FIX_ROUND_CAUSE_TITLES,
  PR_ROUND_KINDS,
  PR_ROUND_KIND_TITLES,
  REWORK_CAUSES,
  REWORK_CAUSE_TITLES,
  SPEC_APPROVAL_KINDS,
  SPEC_APPROVAL_TITLES,
  issueLabel,
  parsePeriod,
  type CountStats,
  type FlowReportDto,
  type ReportTaskRef,
} from '@ai-factory/shared';
import { api, useChanges } from '../api';
import KpiStrip, { type Kpi } from '../components/KpiStrip.vue';
import StageBar from '../components/StageBar.vue';
import TrendChart from '../components/TrendChart.vue';
import { useAsyncAction } from '../composables/useAsyncAction';
import { cost, date, dateTime, duration } from '../format';

const route = useRoute();
const router = useRouter();
const repos = ref<string[]>([]);
const report = ref<FlowReportDto | null>(null);
const { busy: loading, error, run } = useAsyncAction();

const q = (k: string) => (typeof route.query[k] === 'string' ? (route.query[k] as string) : '');
const repo = computed(() => q('repo') || null);
const defaultFrom = ref('');
const PRESETS = computed(() => ['-7 days', defaultFrom.value, '-3 months'].filter(Boolean));
const hasFrom = computed(() => route.query.from !== undefined);
const fromText = computed(() => (hasFrom.value ? q('from') : (report.value?.fromText ?? '')));
const toText = computed(() => q('to'));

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
  const sent = hasFrom.value;
  const p = parsePeriod(sent ? fromText.value : 'now', toText.value);
  if (sent && !p.ok) return;
  await run(async () => {
    const r = await api.flowReport({
      repo: repo.value,
      from: sent && p.ok ? p.from.toISOString() : null,
      to: sent && p.ok ? p.to.toISOString() : toText.value,
    });
    if (!sent) defaultFrom.value = r.fromText;
    report.value = r;
  });
}
useChanges(['tasks'], load);
watch(() => [repo.value, route.query.from, toText.value], load);
void api
  .repositories()
  .then((list) => (repos.value = list.map((r) => r.repo)))
  .catch(() => undefined);

const PERIOD_FIELD = { root: 'flex items-center gap-1.5', label: 'font-normal text-muted' };
const durationOrDash = (v: number | null) => (v === null ? '—' : duration(v));
const costOrDash = (v: number | null) => (v === null ? '—' : cost(v));
const taskName = (t: ReportTaskRef) => issueLabel(t, !repo.value);

const logStartsLate = computed(() => {
  const r = report.value;
  return r?.stateLogSince ? Date.parse(r.stateLogSince) > Date.parse(r.from) : r !== null;
});

function leadTiles(r: FlowReportDto): Kpi[] {
  const l = r.leadTime;
  return [
    { label: 'Merged PRs', value: l.stats.count },
    { label: 'Median lead time', value: durationOrDash(l.stats.medianMs), sub: `max ${durationOrDash(l.stats.maxMs)}` },
    { label: 'Label → PR ready', value: durationOrDash(l.toPr.medianMs), sub: `max ${durationOrDash(l.toPr.maxMs)}` },
    {
      label: 'PR ready → merge',
      value: durationOrDash(l.prWait.medianMs),
      sub: `max ${durationOrDash(l.prWait.maxMs)}`,
    },
    { label: 'Closed with no merge', value: l.closedUnmerged, warn: l.closedUnmerged > 0, sub: 'not in the lead time' },
    { label: 'Open PRs now', value: l.openPrs, sub: 'the factory follows them' },
  ];
}

function automationTiles(r: FlowReportDto): Kpi[] {
  const a = r.automation.specApprovals;
  const n = r.leadTime.stats.count;
  const auto = a.auto + a.no_questions + a.timeout;
  return [
    {
      label: 'Automatic spec approvals',
      value: n ? `${Math.round((auto / n) * 100)}%` : '—',
      sub: `${auto} of ${n}${a.unknown ? ` · ${a.unknown} not known` : ''}`,
    },
    ...SPEC_APPROVAL_KINDS.map((k) => ({ label: SPEC_APPROVAL_TITLES[k].title, value: a[k] })),
    {
      label: 'PR rounds per task',
      value: r.automation.prRounds.median ?? '—',
      sub: `max ${r.automation.prRounds.max ?? '—'}`,
    },
    { label: 'Tasks with PR rounds', value: r.automation.prRounds.tasksWithRounds },
  ];
}

function specTiles(r: FlowReportDto): Kpi[] {
  const s = r.specReview;
  return [
    { label: 'Spec reviews', value: s.stats.count },
    { label: 'Median wait', value: durationOrDash(s.stats.medianMs), sub: `max ${durationOrDash(s.stats.maxMs)}` },
    {
      label: 'Waiting now',
      value: s.waitingNow,
      warn: s.waitingNow > 0,
      sub: s.waitingNow ? `longest ${durationOrDash(s.longestWaitMs)} · Board` : undefined,
      to: '/',
    },
    {
      label: 'Tasks with spec runs',
      value: r.rework.tasksWithSpecRuns,
      sub: `${r.rework.tasksWithRework} with rework`,
    },
    ...REWORK_CAUSES.map((c) => ({ label: `Rework: ${REWORK_CAUSE_TITLES[c]}`, value: r.rework.totals[c] })),
  ];
}

function costTiles(r: FlowReportDto): Kpi[] {
  const c = r.cost;
  return [
    { label: 'Spend in the period', value: cost(c.spendUsd), sub: 'all runs, also with no merge' },
    {
      label: 'Median cost of a merged PR',
      value: costOrDash(c.perMergedPr.medianUsd),
      sub: `max ${costOrDash(c.perMergedPr.maxUsd)}`,
    },
    { label: 'Cost of the merged PRs', value: cost(c.perMergedPr.totalUsd) },
  ];
}

const num = (v: number | null) => (v === null ? '—' : String(Math.round(v * 10) / 10));
const meanOf = (c: CountStats) => num(c.mean);
const spreadOf = (c: CountStats) => `median ${num(c.median)} · max ${num(c.max)}`;
const share = (n: number, of: number): Pick<Kpi, 'value' | 'sub'> => ({
  value: of ? `${Math.round((n / of) * 100)}%` : '—',
  sub: `${n} of ${of}`,
});

function reworkTiles(r: FlowReportDto): Kpi[] {
  const w = r.reworkPerTask;
  return [
    {
      label: 'Spec iterations',
      value: meanOf(w.specIterations),
      sub: spreadOf(w.specIterations),
    },
    {
      label: 'Spec approved at first run',
      ...share(w.specIterations.firstRun, w.specIterations.tasks),
    },
    {
      label: 'Returns to spec',
      value: meanOf(w.specReturns),
      sub: spreadOf(w.specReturns),
    },
    {
      label: 'Tasks with returns',
      ...share(w.specReturns.tasksWithReturns, w.specReturns.tasks),
    },
    {
      label: 'Fix rounds',
      value: meanOf(w.fixRounds),
      sub: spreadOf(w.fixRounds),
    },
    ...FIX_ROUND_CAUSES.map((c) => ({
      label: `Fix rounds: ${FIX_ROUND_CAUSE_TITLES[c]}`,
      value: w.fixRounds.byCause[c],
      sub: `${w.fixRounds.tasksWithRounds} of ${w.fixRounds.tasks} tasks with rounds`,
    })),
    {
      label: 'PR rounds per merged PR',
      value: meanOf(w.prRounds),
      sub: spreadOf(w.prRounds),
    },
    {
      label: 'Merged PRs with PR rounds',
      ...share(w.prRounds.tasksWithRounds, w.prRounds.tasks),
    },
    ...PR_ROUND_KINDS.map((k) => ({
      label: `PR rounds: ${PR_ROUND_KIND_TITLES[k]}`,
      value: w.prRounds.byKind[k],
    })),
    { label: 'Tasks with no rework', ...share(w.noRework, w.tasksWithLog) },
  ];
}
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
        The state log starts on {{ dateTime(report.stateLogSince) }}. The spec review wait, the spec rework, the stages
        of the lead time, and the rework per task have no data before this time.
      </template>
      <template v-else
        >The state log is empty. The spec review wait, the spec rework, the stages, and the rework per task have no data
        yet.</template
      >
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
      <KpiStrip :tiles="leadTiles(report)" />
      <div class="grid gap-2.5 lg:grid-cols-2">
        <UCard :ui="{ body: 'flex flex-col gap-2 sm:p-4' }">
          <div class="text-sm font-semibold">
            Median by {{ report.leadTime.trend.bucketDays === 1 ? 'day' : `${report.leadTime.trend.bucketDays} days` }}
          </div>
          <TrendChart
            v-if="report.leadTime.stats.count"
            :points="report.leadTime.trend.points"
            :bucket-days="report.leadTime.trend.bucketDays"
          />
          <p v-else class="text-sm text-muted">No PR merged in the period.</p>
        </UCard>
        <UCard :ui="{ body: 'flex flex-col gap-2 sm:p-4' }">
          <div class="flex flex-wrap items-baseline gap-x-2">
            <span class="text-sm font-semibold">Where the time goes</span>
            <span class="text-xs text-muted"
              >The sum of the time in each state, {{ report.leadTime.stages.tasks }} of
              {{ report.leadTime.stats.count }} merged tasks. A task from before the state log is not in it.</span
            >
          </div>
          <StageBar v-if="report.leadTime.stages.tasks" :total-ms="report.leadTime.stages.totalMs" />
          <p v-else class="text-sm text-muted">No merged task with a full state log.</p>
        </UCard>
      </div>
      <UCard v-if="report.leadTime.slowest.length" :ui="{ body: 'flex flex-col gap-1.5 sm:p-4' }">
        <div class="text-sm font-semibold">Slowest</div>
        <div v-for="r in report.leadTime.slowest" :key="r.taskId" class="flex items-baseline gap-2 text-sm">
          <span class="w-16 shrink-0 text-right font-semibold tabular-nums">{{ duration(r.leadMs) }}</span>
          <RouterLink :to="`/tasks/${r.taskId}`" class="shrink-0 font-mono text-primary hover:underline">{{
            taskName(r)
          }}</RouterLink>
          <span class="min-w-0 truncate">{{ r.title }}</span>
          <span class="ml-auto shrink-0 text-xs whitespace-nowrap text-muted tabular-nums"
            >{{ durationOrDash(r.toPrMs) }} + {{ durationOrDash(r.prWaitMs) }} · {{ date(r.mergedAt) }}</span
          >
        </div>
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
      <KpiStrip :tiles="automationTiles(report)" :columns="4" />
    </section>

    <section class="mb-7 flex flex-col gap-2.5">
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 class="text-[15px] font-semibold">Spec</h2>
        <span class="text-xs text-muted"
          >The wait in "Spec review" that ended in the period, and the new spec runs by cause. The first spec run of a
          task is not rework.</span
        >
      </div>
      <KpiStrip :tiles="specTiles(report)" :columns="4" />
    </section>

    <section class="mb-7 flex flex-col gap-2.5">
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 class="text-[15px] font-semibold">Cost</h2>
        <span class="text-xs text-muted">The cost of the agent runs. The cost of an epic contains its stories.</span>
      </div>
      <KpiStrip :tiles="costTiles(report)" />
    </section>

    <section class="mb-7 flex flex-col gap-2.5">
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 class="text-[15px] font-semibold">Rework per task</h2>
        <span class="text-xs text-muted"
          >The {{ report.reworkPerTask.base }} tasks that merged in the period. The PR round kinds count the rounds that
          started in the period.</span
        >
      </div>
      <KpiStrip :tiles="reworkTiles(report)" :columns="4" />
    </section>
  </template>
  <UCard v-else-if="loading" class="text-muted">Loading…</UCard>
</template>
