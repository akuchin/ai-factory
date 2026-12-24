<script setup lang="ts">
import type { ProfileDto } from '@ai-factory/shared';
import { useToast } from '@nuxt/ui/composables';
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  CANCELLABLE_STATES,
  isRunOfTask,
  issueLabel,
  LEGACY_PIPELINE,
  ERROR_SHOWN_STATES,
  RETRYABLE_STATES,
  scriptRef,
  STOPPABLE_STATES,
  TASK_STATE_INFO,
  type TaskDetailDto,
  type Usage,
} from '@ai-factory/shared';
import { api, uiConfig, useChanges } from '../api';
import { canApprove } from '../auth';
import { useMe } from '../composables/useMe';
import { useAsyncAction } from '../composables/useAsyncAction';
import { useNow } from '../composables/useNow';
import { canFixChecks, cost, errorText, taskWorkMs } from '../format';
import { bellState, getProfile, toggleBell } from '../profile';
import StateBadge from '../components/StateBadge.vue';
import AgentIcon from '../components/AgentIcon.vue';
import AttentionBlock from '../components/AttentionBlock.vue';
import TaskStatusCard from '../components/TaskStatusCard.vue';
import RunPanel from '../components/RunPanel.vue';
import SpecReview from '../components/SpecReview.vue';
import ProblemPanel from '../components/ProblemPanel.vue';
import PrReviewPanel from '../components/PrReviewPanel.vue';
import EpicPanel from '../components/EpicPanel.vue';
import RunList from '../components/RunList.vue';
import TaskTimeline from '../components/TaskTimeline.vue';
import { readStored, writeStored } from '../storage';
import { hasPersonWait } from '../timeline';

const props = defineProps<{ id: number }>();

const route = useRoute();
const router = useRouter();
const task = ref<TaskDetailDto | null>(null);
const showTimeline = computed(
  () => !!task.value && !task.value.epic && (task.value.runs.length > 1 || hasPersonWait(task.value.history)),
);
const TIMELINE_KEY = 'task.timeline';
const timelineOpen = ref(readStored(TIMELINE_KEY) === 'open');
watch(timelineOpen, (open) => writeStored(TIMELINE_KEY, open ? 'open' : 'closed'));
const { busy, isPending, error, run, load } = useAsyncAction({
  revision: () => task.value,
  refresh: () => refresh(),
});
const liveUsage = ref<Usage | null>(null);
const temporalLink = ref<string | null>(null);
const now = useNow();

const queryRun = (q: typeof route.query) => {
  const id = q.run ?? q.log;
  return typeof id === 'string' ? id : null;
};
const selectedRun = computed(() => queryRun(route.query));
const openRun = computed(() => task.value?.runs.find((r) => r.id === selectedRun.value) ?? null);
watch(selectedRun, () => (liveUsage.value = null));
let taskScrollY = 0;
let runInHistory = false;
function withoutRun() {
  const { run: _run, log: _log, ...query } = route.query;
  return query;
}
watch(selectedRun, async (id, before) => {
  if (id || !before) return;
  runInHistory = false;
  await nextTick();
  window.scrollTo({ top: taskScrollY });
});
function closeRun() {
  if (runInHistory) router.back();
  else void router.replace({ query: withoutRun() });
}
async function toggleRun(id: string) {
  if (id === selectedRun.value) return closeRun();
  const query = { ...withoutRun(), run: id };
  if (openRun.value) await router.replace({ query });
  else {
    taskScrollY = window.scrollY;
    await router.push({ query });
    runInHistory = true;
  }
  window.scrollTo({ top: 0 });
}

const toast = useToast();
const profile = ref<ProfileDto | null>(null);
const bell = computed(() => (task.value && profile.value ? bellState(profile.value, task.value.repo) : null));
getProfile().then(
  (p) => {
    profile.value = p;
  },
  () => {
    profile.value = null;
  },
);
async function clickBell() {
  if (!task.value || !profile.value) return;
  try {
    const result = await toggleBell(profile.value, task.value.repo);
    if (result && 'navigate' in result) await router.push(result.navigate);
    else if (result) profile.value = result;
  } catch (e) {
    toast.add({ title: 'Email notifications failed', description: errorText(e), color: 'error' });
  }
}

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

async function act(action: 'stop' | 'retry' | 'cancel' | 'resolveConflicts' | 'fixChecks') {
  if (!task.value) return;
  confirmCancel.value = false;
  const id = task.value.id;
  await run(() => {
    if (action === 'stop') return api.stop(id);
    if (action === 'retry') return api.retry(id);
    if (action === 'resolveConflicts') return api.resolveConflicts(id);
    if (action === 'fixChecks') return api.fixChecks(id);
    return api.cancel(id);
  }, action);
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
const showFixChecks = computed(() => !!task.value && canFixChecks(task.value));
const canCancel = computed(() => !!task.value && CANCELLABLE_STATES.includes(task.value.state));
const shownError = computed(() => {
  const t = task.value;
  if (!t?.error || !ERROR_SHOWN_STATES.includes(t.state)) return null;
  return t.epic && t.state === 'epic_blocked' ? null : t.error;
});
const needsYou = computed(() => !!task.value && TASK_STATE_INFO[task.value.state].label === 'factory-needs-you');
const taskTabLabel = computed(() => {
  const last = task.value?.specVersions.at(-1);
  return last ? `Spec v${last.version}` : 'Task';
});
const activeStories = computed(() =>
  [...(task.value?.epic?.stories ?? []), ...(task.value?.epic?.fixStories ?? [])].filter(
    (s) => !s.skipped && !!s.state && !TASK_STATE_INFO[s.state].final,
  ),
);
const activeRun = computed(
  () =>
    task.value?.runs.find(
      (r) => (r.state === 'running' || r.state === 'detached') && isRunOfTask(r, task.value?.step),
    ) ?? null,
);
const workMs = computed(() => (task.value ? taskWorkMs(task.value, now.value) : 0));
const totalCost = computed(() => {
  const t = task.value;
  if (!t) return 0;
  const live = activeRun.value && selectedRun.value === activeRun.value.id ? (liveUsage.value?.costUsd ?? 0) : 0;
  return t.totalCostUsd + live;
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
          >{{ issueLabel(task) }}<template v-if="task.story"> (epic issue)</template></a
        >
        <UTooltip v-if="bell" :text="bell.tooltip">
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            :icon="bell.subscribed ? 'i-lucide-bell-ring' : 'i-lucide-bell-off'"
            :aria-label="bell.tooltip"
            :disabled="bell.disabled"
            @click="clickBell"
          />
        </UTooltip>
        <UBadge v-if="task.kind === 'epic'" color="secondary" variant="subtle" label="epic" />
        <UBadge
          v-if="task.prChecksFailed"
          color="error"
          variant="subtle"
          :label="`Failed checks: ${task.prChecksFailed.join(', ')}`"
        />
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
          task.story.epicTitle || issueLabel(task, false)
        }}</RouterLink>
        · base branch <code>{{ task.story.baseBranch }}</code>
      </p>
    </div>

    <AttentionBlock :attention="task.attention" class="mb-4" />

    <div class="flex flex-wrap items-start gap-4">
      <aside
        class="flex min-w-0 flex-[1_1_300px] flex-col gap-3.5 *:shrink-0 min-[960px]:sticky min-[960px]:top-4 min-[960px]:max-h-[calc(100vh-32px)] min-[960px]:max-w-[360px] min-[960px]:overflow-auto"
        aria-label="Status and runs"
      >
        <TaskStatusCard
          :task="task"
          :total-cost="totalCost"
          :work-ms="workMs"
          :wall-ms="wallMs"
          :simulated="simulated"
          :waiting-for="activeRun?.waitingFor ?? null"
        >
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
              :loading="isPending('stop')"
              @click="act('stop')"
            />
            <UButton
              v-if="canRetry"
              icon="i-lucide-rotate-ccw"
              label="Retry"
              class="flex-1 justify-center"
              :disabled="busy"
              :loading="isPending('retry')"
              @click="act('retry')"
            />
            <UButton
              v-if="canResolveConflicts"
              icon="i-lucide-git-merge"
              label="Resolve conflicts"
              class="flex-1 justify-center"
              :disabled="busy"
              :loading="isPending('resolveConflicts')"
              @click="act('resolveConflicts')"
            />
            <UButton
              v-if="showFixChecks"
              icon="i-lucide-wrench"
              label="Fix checks"
              class="flex-1 justify-center"
              :disabled="busy"
              :loading="isPending('fixChecks')"
              @click="act('fixChecks')"
            />
            <UButton
              v-if="canCancel"
              color="error"
              variant="outline"
              icon="i-lucide-x"
              label="Cancel"
              class="flex-1 justify-center"
              :disabled="busy"
              :loading="isPending('cancel')"
              @click="confirmCancel = true"
            />
          </div>
        </TaskStatusCard>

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

        <RunList :runs="task.runs" :selected="openRun?.id ?? null" @open="toggleRun" />
      </aside>

      <div class="flex min-w-0 flex-[999_1_640px] flex-col gap-3.5">
        <UAlert v-if="shownError" color="error" variant="subtle" :title="shownError" />
        <nav v-if="openRun" aria-label="Main panel" class="flex items-end gap-5 border-b border-default">
          <UButton
            color="neutral"
            variant="link"
            class="-mb-px rounded-none border-b-2 border-transparent px-0.5 py-2.5 text-muted"
            @click="closeRun"
          >
            {{ taskTabLabel }}
            <span v-if="needsYou" class="size-2 rounded-full bg-warning"
              ><span class="sr-only">The task waits for you</span></span
            >
          </UButton>
          <span
            class="-mb-px flex items-center gap-1.5 border-b-2 border-primary px-0.5 py-2.5 font-semibold text-highlighted"
            aria-current="page"
          >
            Run: {{ openRun.step }}
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              aria-label="Close the run"
              @click="closeRun"
            />
          </span>
        </nav>
        <UCard v-if="openRun" :ui="{ body: 'p-4 sm:p-5' }">
          <RunPanel :run="openRun" @close="closeRun" @usage="(u) => (liveUsage = u)" />
        </UCard>
        <div v-show="!openRun" class="flex flex-col gap-3.5">
          <EpicPanel v-if="task.epic" :task="task" :epic="task.epic" @changed="refresh" />
          <ProblemPanel :task="task" @changed="refresh" />
          <PrReviewPanel :task="task" />
          <UCollapsible
            v-if="showTimeline"
            v-model:open="timelineOpen"
            class="border border-default bg-default px-4 py-3 github:rounded-md"
          >
            <UButton
              color="neutral"
              variant="link"
              icon="i-lucide-chart-gantt"
              trailing-icon="i-lucide-chevron-down"
              class="group p-0 font-semibold text-default"
              :ui="{ trailingIcon: 'group-data-[state=open]:rotate-180 transition-transform' }"
            >
              Timeline <span class="text-xs font-normal text-muted">where the time went</span>
            </UButton>
            <template #content>
              <div class="mt-2"><TaskTimeline :task="task" /></div>
            </template>
          </UCollapsible>
          <SpecReview
            v-if="task.specVersions.length || task.state === 'spec_running'"
            :task="task"
            @changed="refresh"
          />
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
                      ? `${scriptRef(task.pipeline.prepare)}, limit ${task.pipeline.prepare.maxSeconds} s`
                      : 'none'
                  }}
                </dd>
                <dt class="text-xs font-semibold text-muted">Check</dt>
                <dd>
                  {{
                    task.pipeline.check
                      ? `${scriptRef(task.pipeline.check)}, limit ${task.pipeline.check.maxSeconds} s`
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
                      ><AgentIcon :agent="s.agent" /><template v-if="s.model"> · model {{ s.model }}</template> ·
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
      </div>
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
  </template>
</template>
