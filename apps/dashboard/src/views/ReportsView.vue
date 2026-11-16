<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  REWORK_CAUSES,
  REWORK_CAUSE_TITLES,
  parsePeriod,
  type FlowReportDto,
  type ReportTaskRef,
  type TimeStats,
} from '@ai-factory/shared';
import { api, useChanges } from '../api';
import { duration } from '../format';

/**
 * Process facts of the factory, to find the bottleneck: lead time, spec review wait, and spec rework.
 * The URL keeps the repository and the period. Times show the median and the maximum, not the average.
 */
const DEFAULT_FROM = '-30 days';
const PRESETS = ['-7 days', '-30 days', '-3 months'];

const route = useRoute();
const router = useRouter();
const repos = ref<string[]>([]);
const report = ref<FlowReportDto | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);

const q = (k: string) => (typeof route.query[k] === 'string' ? (route.query[k] as string) : '');
const repo = computed(() => q('repo') || null);
const fromText = computed(() => (route.query.from === undefined ? DEFAULT_FROM : q('from')));
const toText = computed(() => q('to'));

// The input fields. They go to the URL on Enter, on a change of focus, or with a preset.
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
  loading.value = true;
  try {
    report.value = await api.flowReport({ repo: repo.value, from: p.from.toISOString(), to: p.to.toISOString() });
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
useChanges(['tasks'], load);
watch(() => [repo.value, fromText.value, toText.value], load);
void api
  .repositories()
  .then((list) => (repos.value = list.map((r) => r.repo)))
  .catch(() => undefined);

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
const date = (iso: string) => new Date(iso).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
const time = (v: number | null) => (v === null ? '—' : duration(v));
const taskName = (t: ReportTaskRef) => (repo.value ? `#${t.issueNumber}` : `${t.repo}#${t.issueNumber}`);

const logStartsLate = computed(() => {
  const r = report.value;
  return r?.stateLogSince ? Date.parse(r.stateLogSince) > Date.parse(r.from) : r !== null;
});
const statRows = (s: TimeStats) => [
  { label: 'Median', value: time(s.medianMs) },
  { label: 'Maximum', value: time(s.maxMs) },
];
</script>

<template>
  <div class="page-head">
    <div class="head-left">
      <h1>Reports</h1>
      <span class="sub">Process facts of the factory. Times show the median and the maximum.</span>
    </div>
  </div>

  <div class="filters-bar card">
    <div class="segmented" role="group" aria-label="Repository">
      <button :class="{ on: !repo }" :aria-pressed="!repo" @click="setQuery({ repo: null })">All repositories</button>
      <button
        v-for="r in repos"
        :key="r"
        :class="{ on: repo === r }"
        :aria-pressed="repo === r"
        @click="setQuery({ repo: r })"
      >
        {{ r }}
      </button>
    </div>
    <form class="period" @submit.prevent="applyPeriod">
      <label>From <input v-model="fromInput" placeholder="-14 days or 2026-11-01" @change="applyPeriod"></label>
      <label>To <input v-model="toInput" placeholder="now" @change="applyPeriod"></label>
      <span class="presets">
        <button
          v-for="p in PRESETS"
          :key="p"
          type="button"
          :class="{ on: fromText === p && !toText }"
          @click="preset(p)"
        >
          {{ p.replace('-', 'Last ') }}
        </button>
      </span>
    </form>
    <div class="sub small">
      <template v-if="period.ok"
        >{{ dateTime(period.from.toISOString()) }} → {{ toText ? dateTime(period.to.toISOString()) : 'now' }}</template
      >
      <span v-else class="bad">{{ periodError }}</span>
    </div>
  </div>

  <p v-if="error" class="error-box">{{ error }}</p>
  <p v-if="report && logStartsLate" class="note">
    <template v-if="report.stateLogSince">
      The state log starts on {{ dateTime(report.stateLogSince) }}. The spec review wait and the spec rework have no
      data before this time.
    </template>
    <template v-else>The state log is empty. The spec review wait and the spec rework have no data yet.</template>
  </p>

  <template v-if="report">
    <!-- Lead time -->
    <section class="block">
      <div class="block-head">
        <h2>Lead time</h2>
        <span class="sub hint"
          >From the label <code>factory</code> to the merge of the PR. Only the PRs that merged in the period.</span
        >
      </div>
      <div class="stats">
        <div class="card stat">
          <div class="label">Merged PRs</div>
          <div class="value">{{ report.leadTime.stats.count }}</div>
        </div>
        <div v-for="s in statRows(report.leadTime.stats)" :key="s.label" class="card stat">
          <div class="label">{{ s.label }} lead time</div>
          <div class="value">{{ s.value }}</div>
        </div>
        <div class="card stat">
          <div class="label">Label → PR ready</div>
          <div class="value small-value">{{ time(report.leadTime.toPr.medianMs) }}</div>
          <div class="sub">max {{ time(report.leadTime.toPr.maxMs) }}</div>
        </div>
        <div class="card stat">
          <div class="label">PR ready → merge</div>
          <div class="value small-value">{{ time(report.leadTime.prWait.medianMs) }}</div>
          <div class="sub">max {{ time(report.leadTime.prWait.maxMs) }}</div>
        </div>
        <div class="card stat">
          <div class="label">Closed with no merge</div>
          <div class="value" :class="{ warn: report.leadTime.closedUnmerged.length }">
            {{ report.leadTime.closedUnmerged.length }}
          </div>
          <div class="sub">not in the lead time</div>
        </div>
        <div class="card stat">
          <div class="label">Open PRs now</div>
          <div class="value">{{ report.leadTime.openPrs }}</div>
          <div class="sub">the factory follows them</div>
        </div>
      </div>
      <div v-if="report.leadTime.rows.length" class="card table-box">
        <table>
          <thead>
            <tr>
              <th>Task</th>
              <th>PR</th>
              <th>Labeled</th>
              <th>Merged</th>
              <th class="num">Lead time</th>
              <th class="num">Label → PR ready</th>
              <th class="num">PR ready → merge</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in report.leadTime.rows" :key="r.taskId">
              <td>
                <RouterLink :to="`/tasks/${r.taskId}`" class="mono">{{ taskName(r) }}</RouterLink>
                <span class="title">{{ r.title }}</span>
              </td>
              <td>
                <a v-if="r.prUrl" :href="r.prUrl" target="_blank" rel="noopener" class="mono">#{{ r.prNumber }}</a>
              </td>
              <td class="sub nowrap">{{ date(r.labeledAt) }}</td>
              <td class="sub nowrap">{{ date(r.mergedAt) }}</td>
              <td class="num">{{ time(r.leadMs) }}</td>
              <td class="num sub">{{ time(r.toPrMs) }}</td>
              <td class="num sub">{{ time(r.prWaitMs) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="card quiet">No PR merged in the period.</div>
      <div v-if="report.leadTime.closedUnmerged.length" class="card table-box">
        <table>
          <thead>
            <tr>
              <th>Closed with no merge</th>
              <th>PR</th>
              <th>Closed</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in report.leadTime.closedUnmerged" :key="r.taskId">
              <td>
                <RouterLink :to="`/tasks/${r.taskId}`" class="mono">{{ taskName(r) }}</RouterLink>
                <span class="title">{{ r.title }}</span>
              </td>
              <td>
                <a v-if="r.prUrl" :href="r.prUrl" target="_blank" rel="noopener" class="mono">#{{ r.prNumber }}</a>
              </td>
              <td class="sub nowrap">{{ date(r.closedAt) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Spec review wait -->
    <section class="block">
      <div class="block-head">
        <h2>Spec review wait</h2>
        <span class="sub hint"
          >The time that a spec waits in "Spec review" for a person. Only the waits that ended in the period.</span
        >
      </div>
      <div class="stats">
        <div class="card stat">
          <div class="label">Reviews</div>
          <div class="value">{{ report.specReview.stats.count }}</div>
        </div>
        <div v-for="s in statRows(report.specReview.stats)" :key="s.label" class="card stat">
          <div class="label">{{ s.label }} wait</div>
          <div class="value">{{ s.value }}</div>
        </div>
        <div class="card stat">
          <div class="label">Waiting now</div>
          <div class="value" :class="{ warn: report.specReview.waitingNow.length }">
            {{ report.specReview.waitingNow.length }}
          </div>
          <div v-if="report.specReview.waitingNow.length" class="sub">
            longest {{ time(report.specReview.waitingNow[0]!.waitMs) }}
          </div>
        </div>
      </div>
      <div v-if="report.specReview.waitingNow.length" class="card table-box">
        <table>
          <thead>
            <tr>
              <th>Waits now</th>
              <th>Since</th>
              <th class="num">Wait</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="w in report.specReview.waitingNow" :key="w.taskId">
              <td>
                <RouterLink :to="`/tasks/${w.taskId}`" class="mono">{{ taskName(w) }}</RouterLink>
                <span class="title">{{ w.title }}</span>
              </td>
              <td class="sub nowrap">{{ dateTime(w.since) }}</td>
              <td class="num">{{ time(w.waitMs) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Spec rework -->
    <section class="block">
      <div class="block-head">
        <h2>Spec rework</h2>
        <span class="sub hint">New spec runs in the period, by cause. The first spec run of a task is not rework.</span>
      </div>
      <div class="stats">
        <div class="card stat">
          <div class="label">Tasks with spec runs</div>
          <div class="value">{{ report.rework.tasksWithSpecRuns }}</div>
          <div class="sub">{{ report.rework.rows.length }} with rework</div>
        </div>
        <div v-for="c in REWORK_CAUSES" :key="c" class="card stat">
          <div class="label">{{ REWORK_CAUSE_TITLES[c] }}</div>
          <div class="value">{{ report.rework.totals[c] }}</div>
        </div>
      </div>
      <div v-if="report.rework.rows.length" class="card table-box">
        <table>
          <thead>
            <tr>
              <th>Task</th>
              <th v-for="c in REWORK_CAUSES" :key="c" class="num">{{ REWORK_CAUSE_TITLES[c] }}</th>
              <th class="num">Total</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in report.rework.rows" :key="r.taskId">
              <td>
                <RouterLink :to="`/tasks/${r.taskId}`" class="mono">{{ taskName(r) }}</RouterLink>
                <span class="title">{{ r.title }}</span>
              </td>
              <td v-for="c in REWORK_CAUSES" :key="c" class="num" :class="{ sub: !r.counts[c] }">{{ r.counts[c] }}</td>
              <td class="num"><b>{{ r.total }}</b></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="card quiet">No spec rework in the period.</div>
    </section>
  </template>
  <div v-else-if="loading" class="card quiet">Loading…</div>
</template>

<style scoped>
.head-left {
  display: flex;
  align-items: baseline;
  gap: 14px;
  flex-wrap: wrap;
}
.filters-bar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 20px;
}
.segmented,
.presets {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  align-self: flex-start;
  background: var(--surface-2);
  border-radius: 8px;
  flex-wrap: wrap;
}
.segmented button,
.presets button {
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  padding: 5px 12px;
  font-weight: 500;
}
.segmented button:hover:not(:disabled),
.presets button:hover:not(:disabled) {
  background: transparent;
  color: var(--text);
}
.segmented button.on,
.presets button.on {
  background: var(--surface);
  border-color: var(--border);
  color: var(--text);
}
.period {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.period label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
}
.period input {
  font: inherit;
  width: 190px;
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
}
.small {
  font-size: 13px;
}
.bad {
  color: var(--bad);
}
.note {
  background: var(--info-soft);
  color: var(--info);
  border-radius: 6px;
  padding: 8px 12px;
  margin: 0 0 16px;
}

.block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 28px;
}
.block-head {
  display: flex;
  align-items: baseline;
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

.stats {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 10px;
}
.stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 14px;
}
.stat .label {
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
}
.stat .value {
  font-size: 22px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.stat .value.small-value {
  font-size: 18px;
}
.stat .value.warn {
  color: var(--warn);
}
.stat .sub {
  font-size: 12px;
}
.quiet {
  color: var(--muted);
}

.table-box {
  padding: 0;
  overflow-x: auto;
}
.table-box table {
  min-width: 640px;
}
.table-box th,
.table-box td {
  padding: 9px 14px;
  vertical-align: middle;
}
.table-box th {
  white-space: nowrap;
}
.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.nowrap {
  white-space: nowrap;
}
.title {
  margin-left: 6px;
}
.table-box td:first-child {
  min-width: 240px;
}
</style>
