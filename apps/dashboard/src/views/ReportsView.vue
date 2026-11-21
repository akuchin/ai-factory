<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  DEFAULT_REPORT_FROM,
  REWORK_CAUSES,
  REWORK_CAUSE_TITLES,
  SPEC_APPROVAL_KINDS,
  SPEC_APPROVAL_TITLES,
  parsePeriod,
  type FlowReportDto,
  type ReportTaskRef,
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
      <span class="segmented presets">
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
    <section class="block">
      <div class="block-head">
        <h2>Lead time</h2>
        <span class="sub hint"
          >From the label <code>factory</code> to the merge of the PR. Only the PRs that merged in the period.</span
        >
      </div>
      <div class="kpi-grid">
        <div class="card kpi">
          <div class="label">Merged PRs</div>
          <div class="value">{{ report.leadTime.stats.count }}</div>
        </div>
        <div v-for="s in statRows(report.leadTime.stats)" :key="s.label" class="card kpi">
          <div class="label">{{ s.label }} lead time</div>
          <div class="value">{{ s.value }}</div>
        </div>
        <div class="card kpi">
          <div class="label">Label → PR ready</div>
          <div class="value small-value">{{ durationOrDash(report.leadTime.toPr.medianMs) }}</div>
          <div class="sub">max {{ durationOrDash(report.leadTime.toPr.maxMs) }}</div>
        </div>
        <div class="card kpi">
          <div class="label">PR ready → merge</div>
          <div class="value small-value">{{ durationOrDash(report.leadTime.prWait.medianMs) }}</div>
          <div class="sub">max {{ durationOrDash(report.leadTime.prWait.maxMs) }}</div>
        </div>
        <div class="card kpi">
          <div class="label">Closed with no merge</div>
          <div class="value" :class="{ 'value-warn': report.leadTime.closedUnmerged.length }">
            {{ report.leadTime.closedUnmerged.length }}
          </div>
          <div class="sub">not in the lead time</div>
        </div>
        <div class="card kpi">
          <div class="label">Open PRs now</div>
          <div class="value">{{ report.leadTime.openPrs }}</div>
          <div class="sub">the factory follows them</div>
        </div>
      </div>
      <div v-if="report.leadTime.rows.length" class="card table-box wide-first">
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
              <th class="num">PR rounds</th>
              <th>Spec approval</th>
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
              <td class="num">{{ durationOrDash(r.leadMs) }}</td>
              <td class="num sub">{{ durationOrDash(r.toPrMs) }}</td>
              <td class="num sub">{{ durationOrDash(r.prWaitMs) }}</td>
              <td class="num" :class="{ sub: !r.prRounds }">{{ countOrDash(r.prRounds) }}</td>
              <td class="sub nowrap">{{ specApprovalShort(r.specApprovedBy) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="card quiet">No PR merged in the period.</div>
      <div v-if="report.leadTime.closedUnmerged.length" class="card table-box wide-first">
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

    <section class="block">
      <div class="block-head">
        <h2>Work with no person</h2>
        <span class="sub hint"
          >The tasks of the lead time: how their last spec was approved, and the PR rounds after "Request
          changes".</span
        >
      </div>
      <div class="kpi-grid">
        <div class="card kpi">
          <div class="label">Automatic spec approvals</div>
          <div class="value">{{ autoApprovalShare }}</div>
          <div class="sub">
            {{ autoApprovals }} of {{ report.leadTime.rows.length
            }}<template v-if="report.automation.specApprovals.unknown">
              · {{ report.automation.specApprovals.unknown }} not known</template
            >
          </div>
        </div>
        <div v-for="k in SPEC_APPROVAL_KINDS" :key="k" class="card kpi">
          <div class="label">{{ SPEC_APPROVAL_TITLES[k].title }}</div>
          <div class="value">{{ report.automation.specApprovals[k] }}</div>
        </div>
        <div class="card kpi">
          <div class="label">PR rounds per task</div>
          <div class="value small-value">{{ report.automation.prRounds.median ?? '—' }}</div>
          <div class="sub">max {{ report.automation.prRounds.max ?? '—' }}</div>
        </div>
        <div class="card kpi">
          <div class="label">Tasks with PR rounds</div>
          <div class="value">{{ report.automation.prRounds.tasksWithRounds }}</div>
        </div>
      </div>
    </section>

    <section class="block">
      <div class="block-head">
        <h2>Spec review wait</h2>
        <span class="sub hint"
          >The time that a spec waits in "Spec review" for a person. Only the waits that ended in the period.</span
        >
      </div>
      <div class="kpi-grid">
        <div class="card kpi">
          <div class="label">Reviews</div>
          <div class="value">{{ report.specReview.stats.count }}</div>
        </div>
        <div v-for="s in statRows(report.specReview.stats)" :key="s.label" class="card kpi">
          <div class="label">{{ s.label }} wait</div>
          <div class="value">{{ s.value }}</div>
        </div>
        <div class="card kpi">
          <div class="label">Waiting now</div>
          <div class="value" :class="{ 'value-warn': report.specReview.waitingNow.length }">
            {{ report.specReview.waitingNow.length }}
          </div>
          <div v-if="report.specReview.waitingNow.length" class="sub">longest {{ durationOrDash(longestWait) }}</div>
        </div>
      </div>
      <div v-if="report.specReview.waitingNow.length" class="card table-box wide-first">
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
              <td class="num">{{ durationOrDash(w.waitMs) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="block">
      <div class="block-head">
        <h2>Spec rework</h2>
        <span class="sub hint">New spec runs in the period, by cause. The first spec run of a task is not rework.</span>
      </div>
      <div class="kpi-grid">
        <div class="card kpi">
          <div class="label">Tasks with spec runs</div>
          <div class="value">{{ report.rework.tasksWithSpecRuns }}</div>
          <div class="sub">{{ report.rework.rows.length }} with rework</div>
        </div>
        <div v-for="c in REWORK_CAUSES" :key="c" class="card kpi">
          <div class="label">{{ REWORK_CAUSE_TITLES[c] }}</div>
          <div class="value">{{ report.rework.totals[c] }}</div>
        </div>
      </div>
      <div v-if="report.rework.rows.length" class="card table-box wide-first">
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
.filters-bar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 20px;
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
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
}
.note {
  background: var(--info-soft);
  color: var(--info);
  border-radius: var(--radius);
  padding: 8px 12px;
  margin: 0 0 16px;
}

.presets {
  align-self: flex-start;
}
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 10px;
}
.kpi {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 14px;
}
.kpi .label {
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
}
.kpi .value {
  font-size: 22px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.kpi .small-value {
  font-size: 18px;
}
.kpi .value-warn {
  color: var(--warn);
}
.kpi .sub {
  font-size: 12px;
}

.nowrap {
  white-space: nowrap;
}
.title {
  margin-left: 6px;
}
.wide-first td:first-child {
  min-width: 240px;
}
</style>
