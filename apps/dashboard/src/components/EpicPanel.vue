<script setup lang="ts">
import { computed, ref } from 'vue';
import { planGraph, type EpicDto, type EpicStoryDto, type TaskDetailDto } from '@ai-factory/shared';
import { api } from '../api';
import { canApprove } from '../auth';
import { useMe } from '../composables/useMe';
import { useAsyncAction } from '../composables/useAsyncAction';
import { type EpicAction, endedWithoutMerge, epicProgress, syncBlocked, waitText } from '../epic';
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

async function act(action: EpicAction, key?: string) {
  const question = CONFIRM[action];
  if (question && !window.confirm(question)) return;
  const instruction = action === 'replan' ? reason.value.trim() || undefined : undefined;
  const ok = await run(() => api.epicAction(props.task.id, action, { key, instruction }));
  if (!ok) return;
  if (action === 'replan') reason.value = '';
  emit('changed');
}
</script>

<template>
  <section id="epic" class="card epic" :class="{ 'epic-waiting': blocked }">
    <div class="epic-head">
      <h2>Epic</h2>
      <span v-if="epic.branch" class="sub">branch <code>{{ epic.branch }}</code></span>
      <span v-if="epic.plan" class="sub">
        <b class="epic-count">{{ progress.merged }}/{{ progress.total }}</b> stories merged<template
          v-if="progress.skipped"
        >
          · {{ progress.skipped }} skipped</template
        >
        · plan v{{ epic.planVersion }} · stories cost {{ cost(progress.costUsd) }}
      </span>
    </div>
    <p v-if="error" class="error-box">{{ error }}</p>

    <p v-if="!epic.plan" class="sub">
      The plan waits for your review in the section "Plan" below. The stories start after the approval.
    </p>
    <template v-else>
      <MarkdownBlock class="epic-graph" :text="graph" mermaid />
      <p class="sub small">
        Solid arrow: the story starts after the merge of the other story. Dashed arrow: the story waits, because a
        running story changes a common area. Hover a story key to see its areas.
      </p>
      <table>
        <thead>
          <tr>
            <th>Story</th>
            <th>Title</th>
            <th>Depends on</th>
            <th>State</th>
            <th>Pull request</th>
            <th class="num">Cost</th>
            <th v-if="blocked"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in epic.stories" :key="s.key">
            <td class="mono" :title="s.areas.length ? `Areas:\n${s.areas.join('\n')}` : 'No areas'">
              <RouterLink v-if="s.taskId" :to="`/tasks/${s.taskId}`">{{ s.key }}</RouterLink>
              <template v-else>{{ s.key }}</template>
            </td>
            <td>{{ s.title }}</td>
            <td class="mono sub">{{ s.dependsOn.join(', ') || '—' }}</td>
            <td>
              <span v-if="s.skipped" class="badge">skipped</span>
              <StateBadge v-else-if="s.state" :state="s.state" />
              <template v-else>
                <span class="sub">waiting</span>
                <div class="sub small epic-wait">{{ waitText(s, epic.stories) }}</div>
              </template>
            </td>
            <td>
              <a v-if="s.prUrl" :href="s.prUrl" target="_blank" rel="noopener">#{{ s.prNumber }} ↗</a>
              <a
                v-else-if="s.mergedSha"
                :href="`https://github.com/${task.repo}/commit/${s.mergedSha}`"
                target="_blank"
                rel="noopener"
                ><code>{{ s.mergedSha.slice(0, 7) }}</code> ↗</a
              >
              <span v-else class="sub">—</span>
            </td>
            <td class="num">{{ s.costUsd ? cost(s.costUsd) : '—' }}</td>
            <td v-if="blocked" class="epic-row-actions">
              <template v-if="decides(s)">
                <button class="primary small-btn" :disabled="busy" @click="act('restart', s.key)">Restart</button>
                <button class="small-btn" :disabled="busy" @click="act('skip', s.key)">Skip</button>
              </template>
            </td>
          </tr>
        </tbody>
      </table>
    </template>

    <template v-if="epic.fixStories.length">
      <h3 class="epic-sub-head">Fix and sync stories</h3>
      <table>
        <thead>
          <tr>
            <th>Story</th>
            <th>Title</th>
            <th>State</th>
            <th>Pull request</th>
            <th class="num">Cost</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in epic.fixStories" :key="s.key">
            <td class="mono">
              <RouterLink v-if="s.taskId" :to="`/tasks/${s.taskId}`">{{ s.key }}</RouterLink>
              <template v-else>{{ s.key }}</template>
            </td>
            <td>{{ s.title }}</td>
            <td>
              <StateBadge v-if="s.state" :state="s.state" />
              <span v-else class="sub">waiting</span>
            </td>
            <td>
              <a v-if="s.prUrl" :href="s.prUrl" target="_blank" rel="noopener">#{{ s.prNumber }} ↗</a>
              <a
                v-else-if="s.mergedSha"
                :href="`https://github.com/${task.repo}/commit/${s.mergedSha}`"
                target="_blank"
                rel="noopener"
                ><code>{{ s.mergedSha.slice(0, 7) }}</code> ↗</a
              >
              <span v-else class="sub">—</span>
            </td>
            <td class="num">{{ s.costUsd ? cost(s.costUsd) : '—' }}</td>
          </tr>
        </tbody>
      </table>
    </template>

    <div v-if="canReplan" class="epic-decide">
      <h3 class="epic-sub-head">{{ blocked ? 'The epic waits for your decision' : 'Change the plan' }}</h3>
      <p v-if="blocked && task.error" class="epic-reason">{{ task.error }}</p>
      <p v-if="approver && blocked && epic.stories.some(endedWithoutMerge)" class="sub small">
        "Restart" starts the story again from the epic branch. "Skip" marks the story as done, and the stories that
        depend on it can start.
      </p>
      <div v-if="approver && sync" class="row">
        <button class="primary" :disabled="busy" @click="act('retry_sync')">Retry sync</button>
        <button :disabled="busy" @click="act('resolve_sync')">Resolve by agent</button>
        <span class="sub small">
          "Retry sync": you fixed the conflict on the epic branch by hand. "Resolve by agent": a sync story merges the
          default branch into the epic branch.
        </span>
      </div>
      <div v-if="approver" class="epic-replan">
        <textarea
          v-model="reason"
          rows="3"
          placeholder="The reason for a new plan, for example: The API story must come before the database story."
        ></textarea>
        <div class="row">
          <button :disabled="busy" @click="act('replan')">Replan</button>
          <span class="sub small">
            The splitter gets the plan, the merged stories, and the reason. It writes a new plan version for your
            review.
          </span>
        </div>
      </div>
      <p class="sub small">To stop the epic, use <b>Cancel</b> at the top of the page.</p>
    </div>
  </section>
</template>

<style scoped>
.epic {
  margin: 0 0 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.epic-waiting {
  border-color: var(--warn);
}
.epic-head {
  display: flex;
  gap: 14px;
  align-items: baseline;
  flex-wrap: wrap;
}
.epic-head h2 {
  margin: 0;
}
.epic-count {
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
.epic-graph {
  padding: 6px 0;
}
.epic-wait {
  max-width: 260px;
}
.epic-row-actions {
  text-align: right;
  white-space: nowrap;
}
.epic-row-actions button + button {
  margin-left: 6px;
}
.epic-sub-head {
  font-size: 14px;
  margin: 6px 0 0;
}
.epic-decide {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-top: 1px solid var(--border);
  padding-top: 10px;
}
.epic-reason {
  background: var(--warn-soft);
  border-radius: var(--radius);
  padding: 10px 12px;
  margin: 0;
  white-space: pre-wrap;
}
.epic-replan {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
</style>
