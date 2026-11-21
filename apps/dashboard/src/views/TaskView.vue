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

const confirmCancel = ref(false);

async function act(action: 'stop' | 'retry' | 'cancel' | 'resolveConflicts') {
  if (!task.value) return;
  confirmCancel.value = false;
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
  if (label === 'factory-needs-you') return 'text-warning';
  if (label === 'factory-failed') return 'text-error';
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
  <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mb-4" />
  <template v-if="task">
    <div class="mb-4">
      <div class="flex flex-wrap items-center gap-1.5 font-mono text-xs text-muted">
        <RouterLink to="/" class="text-primary hover:underline">Board</RouterLink> /
        <a :href="task.issueUrl" target="_blank" rel="noopener" class="text-primary hover:underline"
          >{{ task.repo }}#{{ task.issueNumber }}<template v-if="task.story"> (epic issue)</template></a
        >
        <UBadge v-if="task.kind === 'epic'" color="secondary" variant="subtle" label="epic" />
        <UBadge
          v-if="task.prConflictBase"
          color="error"
          variant="subtle"
          :label="`Conflict with ${task.prConflictBase}`"
        />
      </div>
      <h1 class="text-xl font-semibold text-highlighted">{{ task.title }}</h1>
      <p v-if="task.story" class="mt-0.5 text-muted">
        Story <code>{{ task.story.key }}</code> of epic
        <RouterLink :to="`/tasks/${task.story.epicTaskId}#epic`" class="text-primary hover:underline">{{
          task.story.epicTitle || `#${task.issueNumber}`
        }}</RouterLink>
        · base branch <code>{{ task.story.baseBranch }}</code>
      </p>
    </div>

    <div class="flex flex-wrap items-start gap-4">
      <div class="flex min-w-0 flex-[999_1_640px] flex-col gap-3.5">
        <UAlert v-if="shownError" color="error" variant="subtle" :title="shownError" />
        <div
          class="flex flex-wrap items-center gap-x-4 gap-y-2 border border-default bg-default px-3.5 py-2.5 github:rounded-md"
        >
          <StateBadge :state="task.state" />
          <b v-if="task.note" :class="statusTone">{{ task.note }}</b>
          <span v-if="task.branch"
            >Branch <code>{{ task.branch }}</code
            ><template v-if="task.headSha"> at <code>{{ shortSha(task.headSha) }}</code></template></span
          >
          <a v-if="task.prUrl" :href="task.prUrl" target="_blank" rel="noopener" class="text-primary hover:underline"
            >Pull request #{{ task.prNumber }} ↗</a
          >
          <span v-else-if="task.branch && !task.withPrs.length" class="text-xs text-muted"
            >No PR yet. The branch stays in the factory until the PR step.</span
          >
          <span v-for="w in task.withRepos" :key="w.repo">
            <code>{{ w.repo }}</code> at <code>{{ shortSha(w.headSha) }}</code>
            <a v-if="w.prUrl" :href="w.prUrl" target="_blank" rel="noopener" class="text-primary hover:underline"
              >PR #{{ w.prNumber }} ↗</a
            >
          </span>
          <UBadge
            v-if="!task.labelPresent"
            color="warning"
            variant="subtle"
            label="The issue no longer has the label. The task continues."
          />
        </div>
        <EpicPanel v-if="task.epic" :task="task" :epic="task.epic" @changed="refresh" />
        <ProblemPanel :task="task" @changed="refresh" />
        <PrReviewPanel :task="task" />
        <SpecReview v-if="task.specVersions.length || task.state === 'spec_running'" :task="task" @changed="refresh" />
        <UCollapsible v-if="task.pipeline" class="border border-default bg-default px-4 py-3 github:rounded-md">
          <UButton
            color="neutral"
            variant="link"
            trailing-icon="i-lucide-chevron-down"
            class="group p-0 font-semibold text-default"
            :ui="{ trailingIcon: 'group-data-[state=open]:rotate-180 transition-transform' }"
          >
            Pipeline <span class="text-xs font-normal text-muted">from {{ task.pipeline.source }}</span>
          </UButton>
          <template #content>
            <dl class="mt-2 grid grid-cols-[160px_1fr] [&>*]:border-b [&>*]:border-default [&>*]:px-2.5 [&>*]:py-2">
              <dt class="text-xs font-semibold text-muted">Spec approval</dt>
              <dd>{{ task.pipeline.specApproval }}</dd>
              <dt class="text-xs font-semibold text-muted">Spec path</dt>
              <dd><code>{{ task.pipeline.specPath }}</code></dd>
              <dt class="text-xs font-semibold text-muted">Prepare</dt>
              <dd>
                {{
                  task.pipeline.prepare
                    ? `${task.pipeline.prepare.source}, limit ${task.pipeline.prepare.maxSeconds} s`
                    : 'none'
                }}
              </dd>
              <dt class="text-xs font-semibold text-muted">Check</dt>
              <dd>
                {{
                  task.pipeline.check
                    ? `${task.pipeline.check.source}, limit ${task.pipeline.check.maxSeconds} s`
                    : 'none: the factory uses the result of the agent'
                }}
              </dd>
              <dt class="text-xs font-semibold text-muted">Limits</dt>
              <dd>
                {{ task.pipeline.maxFixRounds }} fix rounds · {{ task.pipeline.maxSpecChanges }} spec changes ·
                {{ task.pipeline.maxPrRounds ?? LEGACY_PIPELINE.maxPrRounds }} PR rounds · a closed PR waits
                {{ task.pipeline.prClosedDays ?? LEGACY_PIPELINE.prClosedDays }} days
              </dd>
              <template v-for="s in [task.pipeline.spec, task.pipeline.code, ...task.pipeline.checks]" :key="s.name">
                <dt class="text-xs font-semibold text-muted">Step {{ s.name }}</dt>
                <dd class="flex flex-wrap items-center gap-1.5">
                  <span
                    >{{ s.agent }}<template v-if="s.model"> · model {{ s.model }}</template> ·
                    {{ Math.round(s.maxSeconds / 60) }} min · ${{ s.maxCostUsd }}</span
                  >
                  <UBadge v-if="s.instructions" color="primary" variant="subtle" label="own instructions" />
                  <UBadge v-if="s.extraInstructions" color="neutral" variant="subtle" label="extra instructions" />
                </dd>
              </template>
            </dl>
          </template>
        </UCollapsible>
        <p class="text-xs text-muted">
          Workflow <code>{{ task.workflowId }}</code>
          <template v-if="temporalLink">
            ·
            <a :href="temporalLink" target="_blank" rel="noopener" class="text-primary hover:underline"
              >open in Temporal UI ↗</a
            ></template
          >
        </p>
      </div>

      <aside
        class="flex flex-[1_1_300px] flex-col gap-3.5 max-[960px]:order-first min-[960px]:sticky min-[960px]:top-4 min-[960px]:max-h-[calc(100vh-32px)] min-[960px]:max-w-[360px] min-[960px]:overflow-auto"
        aria-label="Status and runs"
      >
        <UCard :ui="{ body: 'flex flex-col gap-2.5 p-4 sm:p-4' }">
          <div class="flex items-center justify-between gap-2">
            <StateBadge :state="task.state" />
            <code class="text-xs text-muted">{{ TASK_STATE_INFO[task.state].label }}</code>
          </div>
          <p v-if="activeRun?.waitingFor" class="text-xs">{{ activeRun.waitingFor }}</p>
          <dl
            class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[13px] [&_dd]:text-right [&_dd]:tabular-nums [&_dt]:text-muted"
          >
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
            <UTooltip text="The sum of the runs / the time from the start of the task">
              <dt class="cursor-help underline decoration-dotted">Agent / wall</dt>
            </UTooltip>
            <dd>{{ duration(workMs) }} / {{ duration(wallMs) }}</dd>
          </dl>
          <div
            v-if="approver && (canStop || canRetry || canCancel || canResolveConflicts)"
            class="flex flex-wrap gap-1.5"
          >
            <UButton
              v-if="canStop"
              color="error"
              variant="outline"
              icon="i-lucide-square"
              label="Stop"
              class="flex-1 justify-center"
              :disabled="busy"
              @click="act('stop')"
            />
            <UButton
              v-if="canRetry"
              icon="i-lucide-rotate-ccw"
              label="Retry"
              class="flex-1 justify-center"
              :disabled="busy"
              @click="act('retry')"
            />
            <UButton
              v-if="canResolveConflicts"
              icon="i-lucide-git-merge"
              label="Resolve conflicts"
              class="flex-1 justify-center"
              :disabled="busy"
              @click="act('resolveConflicts')"
            />
            <UButton
              v-if="canCancel"
              color="error"
              variant="outline"
              icon="i-lucide-x"
              label="Cancel"
              class="flex-1 justify-center"
              :disabled="busy"
              @click="confirmCancel = true"
            />
          </div>
        </UCard>

        <UCard v-if="activeStories.length" :ui="{ body: 'flex flex-col gap-1.5 p-4 sm:p-4' }">
          <h2 class="text-[15px] font-semibold text-highlighted">Stories at work</h2>
          <RouterLink
            v-for="s in activeStories"
            :key="s.key"
            :to="s.taskId ? `/tasks/${s.taskId}` : '#epic'"
            class="flex flex-col gap-0.5 px-2 py-1.5 hover:bg-elevated"
          >
            <span class="flex items-center justify-between gap-2"
              ><code>{{ s.key }}</code> <StateBadge v-if="s.state" :state="s.state" /></span
            >
            <span class="text-xs text-muted">{{ s.title }} · {{ cost(s.costUsd) }}</span>
          </RouterLink>
        </UCard>

        <RunList :runs="task.runs" :selected="selectedRun" @open="openLog" />
      </aside>
    </div>

    <UModal
      v-model:open="confirmCancel"
      title="Cancel the task?"
      description="The current run stops, and the task cannot continue. The branch stays."
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="outline" label="Keep the task" @click="confirmCancel = false" />
          <UButton color="error" label="Cancel the task" :disabled="busy" @click="act('cancel')" />
        </div>
      </template>
    </UModal>

    <LogDrawer :run="openRun" @close="closeLog" @usage="(u) => (liveUsage = u)" />
  </template>
</template>
