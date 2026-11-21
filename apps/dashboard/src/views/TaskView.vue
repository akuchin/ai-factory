<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  CANCELLABLE_STATES,
  LEGACY_PIPELINE,
  ERROR_SHOWN_STATES,
  RETRYABLE_STATES,
  STOPPABLE_STATES,
  shortSha,
  TASK_STATE_INFO,
  type TaskDetailDto,
  type Usage,
} from '@ai-factory/shared';
import { api, uiConfig, useChanges } from '../api';
import { canApprove } from '../auth';
import { useMe } from '../composables/useMe';
import { useAsyncAction } from '../composables/useAsyncAction';
import { useNow } from '../composables/useNow';
import { cost, duration, taskWorkMs, tokens } from '../format';
import StateBadge from '../components/StateBadge.vue';
import SpecReview from '../components/SpecReview.vue';
import ProblemPanel from '../components/ProblemPanel.vue';
import PrReviewPanel from '../components/PrReviewPanel.vue';
import EpicPanel from '../components/EpicPanel.vue';
import RunList from '../components/RunList.vue';
import LogDrawer from '../components/LogDrawer.vue';

const props = defineProps<{ id: number }>();

const route = useRoute();
const router = useRouter();
const task = ref<TaskDetailDto | null>(null);
const { busy, error, run, load } = useAsyncAction();
const liveUsage = ref<Usage | null>(null);
const temporalLink = ref<string | null>(null);
const now = useNow();

// The open log is in the URL, so a link can point to the log of one run.
const selectedRun = computed(() => (typeof route.query.log === 'string' ? route.query.log : null));
const openRun = computed(() => task.value?.runs.find((r) => r.id === selectedRun.value) ?? null);
watch(selectedRun, () => (liveUsage.value = null));
const openLog = (id: string) => router.replace({ query: { ...route.query, log: id } });
const closeLog = () => {
  const { log: _, ...query } = route.query;
  void router.replace({ query });
};

const refresh = () =>
  load(async () => {
    task.value = await api.task(props.id);
    const cfg = await uiConfig();
    const workflowId = encodeURIComponent(task.value.workflowId);
    temporalLink.value = `${cfg.temporalUiUrl}/namespaces/${cfg.temporalNamespace}/workflows/${workflowId}`;
  });
useChanges(['tasks'], refresh);
watch(() => props.id, refresh);

async function act(action: 'stop' | 'retry' | 'cancel' | 'resolveConflicts') {
  if (!task.value) return;
  if (
    action === 'cancel' &&
    !window.confirm('Cancel the task? The current run stops, and the task cannot continue. The branch stays.')
  )
    return;
  const id = task.value.id;
  const ok = await run(() => {
    if (action === 'stop') return api.stop(id);
    if (action === 'retry') return api.retry(id);
    if (action === 'resolveConflicts') return api.resolveConflicts(id);
    return api.cancel(id);
  });
  if (ok) await refresh();
}

const me = useMe();
const approver = computed(() => !!task.value && canApprove(me.value, task.value.repo));
const simulated = computed(() => !!task.value?.runs.some((r) => r.agent === 'simulated'));
const canStop = computed(() => !!task.value && STOPPABLE_STATES.includes(task.value.state));
const canRetry = computed(() => !!task.value && RETRYABLE_STATES.includes(task.value.state));
const canResolveConflicts = computed(() => {
  const t = task.value;
  return !!t && t.kind === 'task' && t.state === 'pr_ready' && !!t.prConflictBase && t.pipeline?.prConflict !== 'auto';
});
const canCancel = computed(() => !!task.value && CANCELLABLE_STATES.includes(task.value.state));
const shownError = computed(() => {
  const t = task.value;
  if (!t?.error || !ERROR_SHOWN_STATES.includes(t.state)) return null;
  // The epic panel shows the reason next to the actions.
  return t.epic && t.state === 'epic_blocked' ? null : t.error;
});
const statusTone = computed(() => {
  const t = task.value;
  if (!t) return '';
  const label = TASK_STATE_INFO[t.state].label;
  if (label === 'factory-needs-you') return 'warn';
  if (label === 'factory-failed') return 'bad';
  return '';
});
const activeStories = computed(() =>
  [...(task.value?.epic?.stories ?? []), ...(task.value?.epic?.fixStories ?? [])].filter(
    (s) => !s.skipped && !!s.state && !TASK_STATE_INFO[s.state].final,
  ),
);
const activeRun = computed(() => task.value?.runs.find((r) => r.state === 'running') ?? null);
const workMs = computed(() => (task.value ? taskWorkMs(task.value, now.value) : 0));
/**
 * The task cost plus the cost of the active run, which the database adds only at the end of the run.
 * The live part is known only while the log of the active run is open.
 */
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
</script>

<template>
  <p v-if="error" class="error-box">{{ error }}</p>
  <template v-if="task">
    <div class="page-head">
      <div>
        <div class="sub mono">
          <RouterLink to="/">Board</RouterLink> /
          <a :href="task.issueUrl" target="_blank" rel="noopener"
            >{{ task.repo }}#{{ task.issueNumber }}<template v-if="task.story"> (epic issue)</template></a
          >
          <span v-if="task.kind === 'epic'" class="badge accent">epic</span>
          <span v-if="task.prConflictBase" class="badge bad">Conflict with {{ task.prConflictBase }}</span>
        </div>
        <h1>{{ task.title }}</h1>
        <p v-if="task.story" class="sub story-of">
          Story <code>{{ task.story.key }}</code> of epic
          <RouterLink :to="`/tasks/${task.story.epicTaskId}#epic`">{{
            task.story.epicTitle || `#${task.issueNumber}`
          }}</RouterLink>
          · base branch <code>{{ task.story.baseBranch }}</code>
        </p>
      </div>
    </div>

    <div class="task-layout">
      <div class="task-main">
        <p v-if="shownError" class="error-box">{{ shownError }}</p>
        <p class="card status-line" :class="statusTone">
          <StateBadge :state="task.state" />
          <b v-if="task.note" class="status-note">{{ task.note }}</b>
          <span v-if="task.branch"
            >Branch <code>{{ task.branch }}</code
            ><template v-if="task.headSha"> at <code>{{ shortSha(task.headSha) }}</code></template></span
          >
          <a v-if="task.prUrl" :href="task.prUrl" target="_blank" rel="noopener">Pull request #{{ task.prNumber }} ↗</a>
          <span v-else-if="task.branch && !task.withPrs.length" class="sub small"
            >No PR yet. The branch stays in the factory until the PR step.</span
          >
          <span v-for="w in task.withRepos" :key="w.repo">
            <code>{{ w.repo }}</code> at <code>{{ shortSha(w.headSha) }}</code>
            <a v-if="w.prUrl" :href="w.prUrl" target="_blank" rel="noopener">PR #{{ w.prNumber }} ↗</a>
          </span>
          <span v-if="!task.labelPresent" class="badge warn"
            >The issue no longer has the label. The task continues.</span
          >
        </p>
        <EpicPanel v-if="task.epic" :task="task" :epic="task.epic" @changed="refresh" />
        <ProblemPanel :task="task" @changed="refresh" />
        <PrReviewPanel :task="task" />
        <SpecReview v-if="task.specVersions.length || task.state === 'spec_running'" :task="task" @changed="refresh" />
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
                <td>
                  {{ task.pipeline.maxFixRounds }} fix rounds · {{ task.pipeline.maxSpecChanges }} spec changes ·
                  {{ task.pipeline.maxPrRounds ?? LEGACY_PIPELINE.maxPrRounds }} PR rounds · a closed PR waits
                  {{ task.pipeline.prClosedDays ?? LEGACY_PIPELINE.prClosedDays }} days
                </td>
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
        <p class="sub small footer">
          Workflow <code>{{ task.workflowId }}</code>
          <template v-if="temporalLink">
            · <a :href="temporalLink" target="_blank" rel="noopener">open in Temporal UI ↗</a></template
          >
        </p>
      </div>

      <aside class="task-side" aria-label="Status and runs">
        <section class="card status">
          <div class="status-top">
            <StateBadge :state="task.state" />
            <code class="sub small">{{ TASK_STATE_INFO[task.state].label }}</code>
          </div>
          <p v-if="activeRun?.waitingFor" class="small status-waiting">{{ activeRun.waitingFor }}</p>
          <dl>
            <dt>Step</dt>
            <dd>
              {{ task.step ?? '—' }} · <template v-if="task.prRound">PR round {{ task.prRound }} · </template>fix round
              {{ task.round }}
            </dd>
            <dt>Checkpoint</dt>
            <dd>v{{ task.checkpointVersion }}</dd>
            <dt>Cost<template v-if="simulated"> (test)</template></dt>
            <dd>
              <b>{{ cost(totalCost) }}</b>
            </dd>
            <dt>Tokens</dt>
            <dd>{{ tokens(task.inputTokens) }} in · {{ tokens(task.outputTokens) }} out</dd>
            <dt title="The sum of the runs / the time from the start of the task">Agent / wall</dt>
            <dd>{{ duration(workMs) }} / {{ duration(wallMs) }}</dd>
          </dl>
          <div v-if="approver && (canStop || canRetry || canCancel || canResolveConflicts)" class="status-actions">
            <button v-if="canStop" class="danger" :disabled="busy" @click="act('stop')">Stop</button>
            <button v-if="canRetry" class="primary" :disabled="busy" @click="act('retry')">Retry</button>
            <button v-if="canResolveConflicts" class="primary" :disabled="busy" @click="act('resolveConflicts')">
              Resolve conflicts
            </button>
            <button v-if="canCancel" class="danger" :disabled="busy" @click="act('cancel')">Cancel</button>
          </div>
        </section>

        <section v-if="activeStories.length" class="card stories">
          <h2>Stories at work</h2>
          <RouterLink
            v-for="s in activeStories"
            :key="s.key"
            :to="s.taskId ? `/tasks/${s.taskId}` : '#epic'"
            class="story"
          >
            <span class="story-top"><code>{{ s.key }}</code> <StateBadge v-if="s.state" :state="s.state" /></span>
            <span class="sub small">{{ s.title }} · {{ cost(s.costUsd) }}</span>
          </RouterLink>
        </section>

        <RunList :runs="task.runs" :selected="selectedRun" @open="openLog" />
      </aside>
    </div>

    <LogDrawer v-if="openRun" :run="openRun" @close="closeLog" @usage="(u) => (liveUsage = u)" />
  </template>
</template>

<style scoped>
.story-of {
  margin: 2px 0 0;
}
.task-layout {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: flex-start;
}
.task-main {
  flex: 999 1 640px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.task-main > * {
  margin: 0;
}
.task-side {
  flex: 1 1 300px;
  max-width: 360px;
  position: sticky;
  top: 16px;
  max-height: calc(100vh - 32px);
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.status-line {
  display: flex;
  gap: 8px 16px;
  align-items: center;
  flex-wrap: wrap;
  padding: 10px 14px;
}
.status-line.warn .status-note {
  color: var(--warn);
}
.status-line.bad .status-note {
  color: var(--bad);
}
.status {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.status-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.status-waiting {
  margin: 0;
}
.status dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 12px;
  margin: 0;
  font-size: 13px;
}
.status dt {
  color: var(--muted);
}
.status dd {
  margin: 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.status-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.status-actions button {
  flex: 1;
}
.stories {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.stories h2 {
  margin: 0;
  font-size: 15px;
}
.story {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-radius: var(--radius);
  color: inherit;
}
.story:hover {
  background: var(--surface-2);
  text-decoration: none;
}
.story-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.pipeline summary {
  cursor: pointer;
  font-weight: 600;
}
.pipeline table {
  margin-top: 8px;
}
.pipeline th {
  width: 160px;
}
@media (max-width: 960px) {
  .task-side {
    order: -1;
    max-width: none;
    position: static;
    max-height: none;
  }
}
</style>
