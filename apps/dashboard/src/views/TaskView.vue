<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  CANCELLABLE_STATES,
  RETRYABLE_STATES,
  STOPPABLE_STATES,
  TASK_STATE_INFO,
  type TaskDetailDto,
  type TaskState,
  type Usage,
} from '@ai-factory/shared';
import { api, uiConfig, useChanges } from '../api';
import { cost, duration, time, tokens } from '../format';
import StateBadge from '../components/StateBadge.vue';
import LogView from '../components/LogView.vue';
import SpecReview from '../components/SpecReview.vue';
import ProblemPanel from '../components/ProblemPanel.vue';
import MarkdownBlock from '../components/MarkdownBlock.vue';

/** States in which the task needs a person and has an error text to show. */
const ATTENTION_STATES: readonly TaskState[] = ['needs_spec_change', 'failed', 'stopped'];

const props = defineProps<{ id: number }>();

const task = ref<TaskDetailDto | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);
const selectedRun = ref<string | null>(null);
const pinned = ref(false);
const liveUsage = ref<Usage | null>(null);
const temporalLink = ref<string | null>(null);
const now = ref(Date.now());
let tick: ReturnType<typeof setInterval>;
onMounted(() => (tick = setInterval(() => (now.value = Date.now()), 1000)));
onBeforeUnmount(() => clearInterval(tick));

async function load() {
  try {
    task.value = await api.task(props.id);
    error.value = null;
    const runs = task.value.runs;
    // Follow the newest run, unless the person selected an older run.
    if (!pinned.value || !runs.some((r) => r.id === selectedRun.value)) {
      const newest = runs[runs.length - 1]?.id ?? null;
      if (newest !== selectedRun.value) liveUsage.value = null;
      selectedRun.value = newest;
    }
    const cfg = await uiConfig();
    const workflowId = encodeURIComponent(task.value.workflowId);
    temporalLink.value = `${cfg.temporalUiUrl}/namespaces/${cfg.temporalNamespace}/workflows/${workflowId}`;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
useChanges(['tasks'], load);
watch(() => props.id, load);

function selectRun(id: string, isNewest: boolean) {
  pinned.value = !isNewest;
  liveUsage.value = null;
  selectedRun.value = id;
}

async function act(action: 'stop' | 'retry' | 'cancel') {
  if (!task.value) return;
  if (
    action === 'cancel' &&
    !window.confirm('Cancel the task? The current run stops, and the task cannot continue. The branch stays.')
  )
    return;
  busy.value = true;
  try {
    await (action === 'stop'
      ? api.stop(task.value.id)
      : action === 'retry'
        ? api.retry(task.value.id)
        : api.cancel(task.value.id));
    pinned.value = false;
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

const simulated = computed(() => !!task.value?.runs.some((r) => r.agent === 'simulated'));
const canStop = computed(() => !!task.value && STOPPABLE_STATES.includes(task.value.state));
const canRetry = computed(() => !!task.value && RETRYABLE_STATES.includes(task.value.state));
const canCancel = computed(() => !!task.value && CANCELLABLE_STATES.includes(task.value.state));
const selectedEvidence = computed(() => task.value?.runs.find((r) => r.id === selectedRun.value)?.evidence ?? null);
const activeRun = computed(() => task.value?.runs.find((r) => r.state === 'running') ?? null);
const workMs = computed(() => {
  const t = task.value;
  if (!t) return 0;
  return t.runMs + (t.activeRunStartedAt ? now.value - Date.parse(t.activeRunStartedAt) : 0);
});
/** The task cost plus the cost of the active run, which the database adds only at the end of the run. */
const totalCost = computed(() => {
  const t = task.value;
  if (!t) return 0;
  const live = activeRun.value && selectedRun.value === activeRun.value.id ? (liveUsage.value?.costUsd ?? 0) : 0;
  return t.costUsd + live;
});
const wallMs = computed(() => {
  const t = task.value;
  if (!t) return 0;
  return (t.finishedAt ? Date.parse(t.finishedAt) : now.value) - Date.parse(t.createdAt);
});
function runMs(r: TaskDetailDto['runs'][number]) {
  return (r.finishedAt ? Date.parse(r.finishedAt) : now.value) - Date.parse(r.startedAt);
}
</script>

<template>
  <p v-if="error" class="error-box">{{ error }}</p>
  <template v-if="task">
    <div class="page-head">
      <div>
        <div class="sub mono">
          <RouterLink to="/">Board</RouterLink> /
          <a :href="task.issueUrl" target="_blank" rel="noopener">{{ task.repo }}#{{ task.issueNumber }}</a>
        </div>
        <h1>{{ task.title }}</h1>
      </div>
      <div class="actions">
        <button class="danger" :disabled="!canStop || busy" @click="act('stop')">Stop</button>
        <button class="primary" :disabled="!canRetry || busy" @click="act('retry')">Retry</button>
        <button class="danger" :disabled="!canCancel || busy" @click="act('cancel')">Cancel</button>
      </div>
    </div>

    <div class="stats">
      <div class="card stat">
        <span class="sub">State</span>
        <StateBadge :state="task.state" />
        <span class="sub small">label <code>{{ TASK_STATE_INFO[task.state].label }}</code></span>
      </div>
      <div class="card stat">
        <span class="sub">Step</span>
        <b>{{ task.step ?? '—' }}</b>
        <span class="sub small">fix round {{ task.round }} · checkpoint v{{ task.checkpointVersion }}</span>
      </div>
      <div class="card stat">
        <span class="sub">Agent run time</span>
        <b>{{ duration(workMs) }}</b>
        <span class="sub small">sum of runs · wall time {{ duration(wallMs) }}</span>
      </div>
      <div class="card stat">
        <span class="sub">Cost <span v-if="simulated" class="small">(test values)</span></span>
        <b>{{ cost(totalCost) }}</b>
        <span class="sub small">{{ tokens(task.inputTokens) }} in · {{ tokens(task.outputTokens) }} out</span>
      </div>
    </div>

    <p v-if="task.error && ATTENTION_STATES.includes(task.state)" class="error-box">{{ task.error }}</p>
    <p v-if="task.note" class="card note">{{ task.note }}</p>
    <p v-if="!task.labelPresent" class="badge warn">The issue no longer has the label. The task continues.</p>
    <p v-if="task.branch || task.prUrl || task.withRepos.length" class="card git">
      <span v-if="task.branch"
        >Branch <code>{{ task.branch }}</code> at <code>{{ task.headSha?.slice(0, 7) }}</code></span
      >
      <a v-if="task.prUrl" :href="task.prUrl" target="_blank" rel="noopener">Pull request #{{ task.prNumber }} ↗</a>
      <span v-else-if="!task.withPrs.length" class="sub small"
        >No PR yet. The branch stays in the factory until the PR step.</span
      >
      <span v-for="w in task.withRepos" :key="w.repo">
        <code>{{ w.repo }}</code> at <code>{{ w.headSha.slice(0, 7) }}</code>
        <a v-if="w.prUrl" :href="w.prUrl" target="_blank" rel="noopener">PR #{{ w.prNumber }} ↗</a>
      </span>
    </p>
    <ProblemPanel :task="task" @changed="load" />
    <SpecReview v-if="task.specVersions.length || task.state === 'spec_running'" :task="task" @changed="load" />
    <details v-if="task.pipeline" class="card pipeline">
      <summary>Pipeline <span class="sub small">from {{ task.pipeline.source }}</span></summary>
      <table>
        <tbody>
          <tr>
            <th>Spec approval</th>
            <td>{{ task.pipeline.specApproval }}</td>
          </tr>
          <tr>
            <th>Spec path</th>
            <td><code>{{ task.pipeline.specPath }}</code></td>
          </tr>
          <tr>
            <th>Prepare</th>
            <td>
              {{
                task.pipeline.prepare
                  ? `${task.pipeline.prepare.source}, limit ${task.pipeline.prepare.maxSeconds} s`
                  : 'none'
              }}
            </td>
          </tr>
          <tr>
            <th>Check</th>
            <td>
              {{
                task.pipeline.check
                  ? `${task.pipeline.check.source}, limit ${task.pipeline.check.maxSeconds} s`
                  : 'none: the factory uses the result of the agent'
              }}
            </td>
          </tr>
          <tr>
            <th>Limits</th>
            <td>{{ task.pipeline.maxFixRounds }} fix rounds · {{ task.pipeline.maxSpecChanges }} spec changes</td>
          </tr>
          <tr v-for="s in [task.pipeline.spec, task.pipeline.code, ...task.pipeline.checks]" :key="s.name">
            <th>Step {{ s.name }}</th>
            <td>
              {{ s.agent }}<template v-if="s.model"> · model {{ s.model }}</template> ·
              {{ Math.round(s.maxSeconds / 60) }} min · ${{ s.maxCostUsd }}
              <span v-if="s.instructions" class="badge accent">own instructions</span>
              <span v-if="s.extraInstructions" class="badge">extra instructions</span>
            </td>
          </tr>
        </tbody>
      </table>
    </details>

    <div class="grid">
      <section class="card runs">
        <h2>Runs</h2>
        <div v-if="task.runs.length === 0" class="empty">No runs yet.</div>
        <button
          v-for="(r, i) in [...task.runs].reverse()"
          :key="r.id"
          class="run"
          :class="{ selected: r.id === selectedRun }"
          @click="selectRun(r.id, i === 0)"
        >
          <div class="run-top">
            <b>{{ r.step }}</b>
            <StateBadge :state="r.state" />
          </div>
          <div class="sub small">
            round {{ r.round }} · attempt {{ r.attempt }} · {{ r.runner ?? 'waiting' }} · {{ time(r.startedAt) }}
          </div>
          <div class="sub small">
            {{ duration(runMs(r)) }} · {{ cost(r.usage.costUsd) }} · <span title="agent">{{ r.agent }}</span
            ><template v-if="r.modelTier || r.model">
              · <span :title="`model level ${r.modelTier ?? 'not known'}`">{{ r.model ?? 'default model' }}</span
              ><template v-if="r.modelTier"> ({{ r.modelTier }})</template></template
            >
          </div>
          <div v-if="r.summary" class="small">{{ r.summary }}</div>
          <div v-if="r.error" class="small bad">{{ r.error }}</div>
          <div v-if="r.findings.length" class="small">
            <span v-for="(f, k) in r.findings" :key="k" class="badge" :class="f.severity === 'blocking' ? 'bad' : ''">
              {{ f.severity }}: {{ f.title }}
            </span>
          </div>
        </button>
      </section>
      <section class="card">
        <h2>Live log</h2>
        <details v-if="selectedEvidence" class="evidence" open>
          <summary>Evidence of this run</summary>
          <MarkdownBlock :text="selectedEvidence" />
        </details>
        <LogView v-if="selectedRun" :run-id="selectedRun" @usage="(u) => (liveUsage = u)" />
        <div v-else class="empty">The log starts with the first run.</div>
      </section>
    </div>

    <p class="sub small footer">
      Workflow <code>{{ task.workflowId }}</code>
      <template v-if="temporalLink">
        · <a :href="temporalLink" target="_blank" rel="noopener">open in Temporal UI ↗</a></template
      >
    </p>
  </template>
</template>

<style scoped>
.actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin-bottom: 14px;
}
.stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: flex-start;
}
.stat b {
  font-size: 18px;
  font-variant-numeric: tabular-nums;
}
.small {
  font-size: 12.5px;
}
.bad {
  color: var(--bad);
}
.note {
  margin: 0 0 14px;
}
.git {
  display: flex;
  gap: 16px;
  align-items: center;
  flex-wrap: wrap;
  margin: 0 0 14px;
}
.pipeline {
  margin: 0 0 14px;
}
.pipeline summary {
  cursor: pointer;
  font-weight: 600;
}
.evidence {
  margin-bottom: 12px;
}
.evidence summary {
  cursor: pointer;
  font-weight: 600;
}
.pipeline table {
  margin-top: 8px;
}
.pipeline th {
  width: 160px;
}
.grid {
  display: grid;
  grid-template-columns: 340px 1fr;
  gap: 14px;
  margin-top: 14px;
}
.runs {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 560px;
  overflow: auto;
}
.run {
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 3px;
  border-radius: 6px;
  padding: 8px 10px;
}
.run.selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.run-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.run .badge {
  margin: 2px 4px 0 0;
  white-space: normal;
}
.footer {
  margin-top: 14px;
}
@media (max-width: 900px) {
  .stats {
    grid-template-columns: repeat(2, 1fr);
  }
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
