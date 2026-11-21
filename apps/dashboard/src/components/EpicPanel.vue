<script setup lang="ts">
import { computed, ref } from 'vue';
import type { TableColumn } from '@nuxt/ui';
import { planGraph, type EpicDto, type EpicStoryDto, type TaskDetailDto } from '@ai-factory/shared';
import { api } from '../api';
import { canApprove } from '../auth';
import { useMe } from '../composables/useMe';
import { useAsyncAction } from '../composables/useAsyncAction';
import { type EpicAction, depDone, endedWithoutMerge, epicProgress, syncBlocked, waitText } from '../epic';
import { cost } from '../format';
import MarkdownBlock from './MarkdownBlock.vue';
import StateBadge from './StateBadge.vue';

const props = defineProps<{ task: TaskDetailDto; epic: EpicDto }>();
const emit = defineEmits<{ changed: [] }>();

const me = useMe();
const approver = computed(() => canApprove(me.value, props.task.repo));
const reason = ref('');
const { busy, error, run } = useAsyncAction();

const blocked = computed(() => props.task.state === 'epic_blocked');
const canReplan = computed(() => blocked.value || props.task.state === 'stories_running');
const sync = computed(() => blocked.value && syncBlocked(props.task));
const progress = computed(() => epicProgress(props.epic));
const graph = computed(() => planGraph(props.epic.stories));
const decides = (s: EpicStoryDto) => approver.value && blocked.value && endedWithoutMerge(s);

const CONFIRM: Partial<Record<EpicAction, string>> = {
  skip: 'Skip the story? The stories that depend on it can start without it.',
  replan: 'Replan the epic? The splitter writes a new plan version. You review it before the stories continue.',
};

const pending = ref<{ action: EpicAction; key?: string } | null>(null);
const asking = ref(false);
const isPending = (action: EpicAction, key?: string) =>
  busy.value && pending.value?.action === action && pending.value.key === key;

const TABLE_UI = { th: 'py-2 text-[13px]', td: 'py-2 text-[13px]' };

const COLUMNS: TableColumn<EpicStoryDto>[] = [
  { accessorKey: 'key', header: 'Story' },
  { accessorKey: 'title', header: 'Title', meta: { class: { td: 'whitespace-normal min-w-48' } } },
  { id: 'dependsOn', header: 'Depends on', meta: { class: { td: 'whitespace-normal min-w-32' } } },
  { id: 'state', header: 'State' },
  { id: 'pr', header: 'Pull request' },
  { id: 'cost', header: 'Cost', meta: { class: { th: 'text-right', td: 'text-right tabular-nums' } } },
];
const storyColumns = computed<TableColumn<EpicStoryDto>[]>(() =>
  blocked.value
    ? [...COLUMNS, { id: 'actions', header: '', meta: { class: { td: 'text-right whitespace-nowrap' } } }]
    : COLUMNS,
);
const fixColumns = COLUMNS.filter((c) => c.id !== 'dependsOn');

function act(action: EpicAction, key?: string) {
  pending.value = { action, key };
  if (CONFIRM[action]) {
    asking.value = true;
    return;
  }
  void send();
}

async function send() {
  asking.value = false;
  if (!pending.value) return;
  const { action, key } = pending.value;
  const instruction = action === 'replan' ? reason.value.trim() || undefined : undefined;
  const ok = await run(() => api.epicAction(props.task.id, action, { key, instruction }));
  if (!ok) return;
  if (action === 'replan') reason.value = '';
  emit('changed');
}
</script>

<template>
  <UCard id="epic" class="mb-3.5" :class="{ 'ring-warning': blocked }" :ui="{ body: 'flex flex-col gap-2.5 sm:p-4' }">
    <div class="flex flex-wrap items-baseline gap-3.5">
      <h2 class="flex items-center gap-1.5 text-[15px] font-semibold text-secondary">
        <UIcon name="i-lucide-layers" class="size-4 self-center" />Epic
      </h2>
      <span v-if="epic.branch" class="text-muted">branch <code>{{ epic.branch }}</code></span>
      <span v-if="epic.plan" class="text-muted">
        <b class="text-highlighted tabular-nums">{{ progress.merged }}/{{ progress.total }}</b> stories merged<template
          v-if="progress.skipped"
        >
          · {{ progress.skipped }} skipped</template
        >
        · plan v{{ epic.planVersion }} · stories cost {{ cost(progress.costUsd) }}
      </span>
    </div>
    <UAlert v-if="error" color="error" variant="subtle" :title="error" />

    <p v-if="!epic.plan" class="text-muted">
      The plan waits for your review in the section "Plan" below. The stories start after the approval.
    </p>
    <template v-else>
      <MarkdownBlock class="py-1.5" :text="graph" mermaid />
      <p class="text-xs text-muted">
        Solid arrow: the story starts after the merge of the other story. Dashed arrow: the story waits, because a
        running story changes a common area. Hover a story key to see its areas.
      </p>
      <UTable
        :data="epic.stories"
        :columns="storyColumns"
        class="border border-default github:rounded-md"
        :ui="TABLE_UI"
      >
        <template #key-cell="{ row: { original: s } }">
          <UTooltip>
            <span class="font-mono text-xs">
              <RouterLink v-if="s.taskId" :to="`/tasks/${s.taskId}`" class="text-primary hover:underline">{{
                s.key
              }}</RouterLink>
              <template v-else>{{ s.key }}</template>
            </span>
            <template #content>
              <span class="whitespace-pre-line">{{
                s.areas.length ? `Areas:\n${s.areas.join('\n')}` : 'No areas'
              }}</span>
            </template>
          </UTooltip>
        </template>
        <template #dependsOn-cell="{ row: { original: s } }">
          <div v-if="s.dependsOn.length" class="flex flex-col gap-0.5 font-mono text-xs">
            <span
              v-for="d in s.dependsOn"
              :key="d"
              class="inline-flex items-center gap-1 whitespace-nowrap"
              :class="depDone(d, epic.stories) ? 'text-muted' : 'text-highlighted'"
            >
              <UIcon v-if="depDone(d, epic.stories)" name="i-lucide-check" class="size-3.5 text-success" />
              <UIcon v-else name="i-lucide-clock" class="size-3.5 text-muted" />
              {{ d }}
            </span>
          </div>
          <span v-else class="text-muted">—</span>
        </template>
        <template #state-cell="{ row: { original: s } }">
          <UBadge v-if="s.skipped" color="neutral" variant="subtle" label="skipped" />
          <StateBadge v-else-if="s.state" :state="s.state" />
          <template v-else>
            <span class="text-muted">waiting</span>
            <div v-if="waitText(s, epic.stories)" class="max-w-56 min-w-36 text-xs whitespace-normal text-muted">
              {{ waitText(s, epic.stories) }}
            </div>
          </template>
        </template>
        <template #pr-cell="{ row: { original: s } }">
          <a v-if="s.prUrl" :href="s.prUrl" target="_blank" rel="noopener" class="text-primary hover:underline"
            >#{{ s.prNumber }} ↗</a
          >
          <a
            v-else-if="s.mergedSha"
            :href="`https://github.com/${task.repo}/commit/${s.mergedSha}`"
            target="_blank"
            rel="noopener"
            class="text-primary hover:underline"
            ><code>{{ s.mergedSha.slice(0, 7) }}</code> ↗</a
          >
          <span v-else class="text-muted">—</span>
        </template>
        <template #cost-cell="{ row: { original: s } }">{{ s.costUsd ? cost(s.costUsd) : '—' }}</template>
        <template #actions-cell="{ row: { original: s } }">
          <div v-if="decides(s)" class="inline-flex gap-1.5">
            <UButton
              size="xs"
              label="Restart"
              :disabled="busy"
              :loading="isPending('restart', s.key)"
              @click="act('restart', s.key)"
            />
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              label="Skip"
              :disabled="busy"
              :loading="isPending('skip', s.key)"
              @click="act('skip', s.key)"
            />
          </div>
        </template>
      </UTable>
    </template>

    <template v-if="epic.fixStories.length">
      <h3 class="mt-1.5 text-sm font-semibold">Fix and sync stories</h3>
      <UTable
        :data="epic.fixStories"
        :columns="fixColumns"
        class="border border-default github:rounded-md"
        :ui="TABLE_UI"
      >
        <template #key-cell="{ row: { original: s } }">
          <span class="font-mono text-xs">
            <RouterLink v-if="s.taskId" :to="`/tasks/${s.taskId}`" class="text-primary hover:underline">{{
              s.key
            }}</RouterLink>
            <template v-else>{{ s.key }}</template>
          </span>
        </template>
        <template #state-cell="{ row: { original: s } }">
          <StateBadge v-if="s.state" :state="s.state" />
          <span v-else class="text-muted">waiting</span>
        </template>
        <template #pr-cell="{ row: { original: s } }">
          <a v-if="s.prUrl" :href="s.prUrl" target="_blank" rel="noopener" class="text-primary hover:underline"
            >#{{ s.prNumber }} ↗</a
          >
          <a
            v-else-if="s.mergedSha"
            :href="`https://github.com/${task.repo}/commit/${s.mergedSha}`"
            target="_blank"
            rel="noopener"
            class="text-primary hover:underline"
            ><code>{{ s.mergedSha.slice(0, 7) }}</code> ↗</a
          >
          <span v-else class="text-muted">—</span>
        </template>
        <template #cost-cell="{ row: { original: s } }">{{ s.costUsd ? cost(s.costUsd) : '—' }}</template>
      </UTable>
    </template>

    <div v-if="canReplan" class="flex flex-col gap-2.5 border-t border-default pt-2.5">
      <h3 class="mt-1.5 text-sm font-semibold">
        {{ blocked ? 'The epic waits for your decision' : 'Change the plan' }}
      </h3>
      <p v-if="blocked && task.error" class="bg-warning/10 px-3 py-2.5 whitespace-pre-wrap">{{ task.error }}</p>
      <p v-if="approver && blocked && epic.stories.some(endedWithoutMerge)" class="text-xs text-muted">
        "Restart" starts the story again from the epic branch. "Skip" marks the story as done, and the stories that
        depend on it can start.
      </p>
      <div v-if="approver && sync" class="flex flex-wrap items-center gap-2.5">
        <UButton label="Retry sync" :disabled="busy" :loading="isPending('retry_sync')" @click="act('retry_sync')" />
        <UButton
          color="neutral"
          variant="outline"
          label="Resolve by agent"
          :disabled="busy"
          :loading="isPending('resolve_sync')"
          @click="act('resolve_sync')"
        />
        <span class="text-xs text-muted">
          "Retry sync": you fixed the conflict on the epic branch by hand. "Resolve by agent": a sync story merges the
          default branch into the epic branch.
        </span>
      </div>
      <div v-if="approver" class="flex flex-col gap-2">
        <UTextarea
          v-model="reason"
          :rows="3"
          autoresize
          class="w-full"
          placeholder="The reason for a new plan, for example: The API story must come before the database story."
        />
        <div class="flex flex-wrap items-center gap-2.5">
          <UButton
            color="neutral"
            variant="outline"
            label="Replan"
            :disabled="busy"
            :loading="isPending('replan')"
            @click="act('replan')"
          />
          <span class="text-xs text-muted">
            The splitter gets the plan, the merged stories, and the reason. It writes a new plan version for your
            review.
          </span>
        </div>
      </div>
      <p class="text-xs text-muted">To stop the epic, use <b>Cancel</b> at the top of the page.</p>
    </div>

    <UModal
      v-model:open="asking"
      :title="pending ? (CONFIRM[pending.action] ?? '') : ''"
      :ui="{ footer: 'justify-end' }"
    >
      <template #footer>
        <UButton color="neutral" variant="outline" label="Back" @click="asking = false" />
        <UButton :label="pending?.action === 'skip' ? 'Skip' : 'Replan'" @click="send" />
      </template>
    </UModal>
  </UCard>
</template>
