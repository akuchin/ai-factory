<script setup lang="ts">
import { computed } from 'vue';
import { DEFAULT_MAX_PR_ROUNDS, type TaskDetailDto } from '@ai-factory/shared';
import { time } from '../format';
import MarkdownBlock from './MarkdownBlock.vue';

const props = defineProps<{ task: TaskDetailDto }>();

const rounds = computed(() => {
  const byRound = new Map<number, TaskDetailDto['prReviews']>();
  for (const r of props.task.prReviews) byRound.set(r.prRound, [...(byRound.get(r.prRound) ?? []), r]);
  return [...byRound.entries()]
    .sort(([a], [b]) => b - a)
    .map(([prRound, reviews]) => ({ prRound, reviews, comments: reviews.flatMap((r) => r.comments) }));
});
const limit = computed(() => props.task.pipeline?.maxPrRounds ?? DEFAULT_MAX_PR_ROUNDS);
</script>

<template>
  <section v-if="rounds.length" id="pr-reviews" class="card pr-reviews">
    <h2>
      PR reviews
      <span class="sub small">PR rounds: {{ task.prRound }} of {{ limit }}</span>
    </h2>
    <details v-for="(r, i) in rounds" :key="r.prRound" class="round" :open="i === 0">
      <summary>
        <b>PR round {{ r.prRound }}</b>
        <span class="sub small">
          "Request changes" of {{ [...new Set(r.reviews.map((x) => x.author))].join(', ') }} ·
          {{ r.comments.length }} threads
        </span>
      </summary>
      <div v-for="rv in r.reviews" :key="rv.id" class="review">
        <div class="sub small">
          {{ rv.author }}<template v-if="rv.submittedAt"> · {{ time(rv.submittedAt) }}</template>
          <a v-if="rv.url" :href="rv.url" target="_blank" rel="noopener"> · review ↗</a>
        </div>
        <MarkdownBlock v-if="rv.body.trim()" :text="rv.body" />
      </div>
      <div v-for="c in r.comments" :key="c.id" class="thread">
        <div class="sub small">
          <code v-if="c.path">{{ c.path }}<template v-if="c.line">:{{ c.line }}</template></code>
          · {{ c.author }}
          <span v-if="c.earlier" class="badge">earlier review</span>
        </div>
        <MarkdownBlock :text="c.body" />
        <div v-if="c.reply" class="reply">
          <span class="sub small">Reply of the agent{{ c.repliedAt ? ' · posted on GitHub' : '' }}:</span>
          {{ c.reply }}
        </div>
        <div v-else class="sub small">No reply yet.</div>
      </div>
    </details>
  </section>
</template>

<style scoped>
.pr-reviews {
  margin: 0 0 14px;
}
.round summary {
  cursor: pointer;
  display: flex;
  gap: 10px;
  align-items: baseline;
  flex-wrap: wrap;
}
.review,
.thread {
  border-top: 1px solid var(--border);
  padding: 8px 0;
}
.reply {
  background: var(--accent-soft);
  border-radius: 6px;
  padding: 6px 10px;
  white-space: pre-wrap;
}
</style>
