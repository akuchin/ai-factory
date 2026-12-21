<script setup lang="ts">
import { computed } from 'vue';
import { LEGACY_PIPELINE, type PrRoute, type TaskDetailDto, type TriageKind } from '@ai-factory/shared';
import { time } from '../format';
import MarkdownBlock from './MarkdownBlock.vue';

const props = defineProps<{ task: TaskDetailDto }>();

const rounds = computed(() => {
  const byRound = new Map<number, TaskDetailDto['prReviews']>();
  for (const r of props.task.prReviews) byRound.set(r.prRound, [...(byRound.get(r.prRound) ?? []), r]);
  for (const r of props.task.prRounds) if (r.kind === 'ci') byRound.set(r.prRound, []);
  return [...byRound.entries()]
    .sort(([a], [b]) => b - a)
    .map(([prRound, reviews]) => ({
      prRound,
      reviews,
      comments: reviews.flatMap((r) => r.comments),
      info: props.task.prRounds.find((x) => x.prRound === prRound) ?? null,
    }));
});

const ROUTE_TEXT: Record<PrRoute, string> = {
  spec: 'new spec version, then code',
  code: 'fix round in the code',
  reply: 'only replies, no push',
};
const KIND_TEXT: Record<TriageKind, string> = { code: 'code', test: 'test', spec: 'spec', no_change: 'no change' };
const reviewRounds = computed(() => props.task.prRound - props.task.prRounds.filter((x) => x.kind === 'ci').length);
const limit = computed(() => props.task.pipeline?.maxPrRounds ?? LEGACY_PIPELINE.maxPrRounds);
</script>

<template>
  <UCard v-if="rounds.length" id="pr-reviews" class="mb-3.5" :ui="{ body: 'flex flex-col gap-2 sm:p-4' }">
    <h2 class="flex flex-wrap items-baseline gap-2 text-[15px] font-semibold">
      PR reviews
      <span class="text-xs font-normal text-muted">PR rounds: {{ reviewRounds }} of {{ limit }}</span>
    </h2>
    <UCollapsible v-for="(r, i) in rounds" :key="r.prRound" :default-open="i === 0">
      <UButton
        color="neutral"
        variant="ghost"
        block
        trailing-icon="i-lucide-chevron-down"
        class="justify-start px-0"
        :ui="{ trailingIcon: 'ms-auto transition-transform group-data-[state=open]:rotate-180' }"
      >
        <span class="flex flex-wrap items-baseline gap-2.5 text-left">
          <b>PR round {{ r.prRound }}</b>
          <span v-if="r.info?.kind === 'ci'" class="text-xs font-normal text-muted">
            CI round · failed checks: {{ r.info.ciFailed.join(', ') || 'unknown' }}
          </span>
          <span v-else class="text-xs font-normal text-muted">
            "Request changes" of {{ [...new Set(r.reviews.map((x) => x.author))].join(', ') }} ·
            {{ r.comments.length }} threads
          </span>
          <UBadge v-if="r.info?.kind === 'ci'" color="neutral" variant="subtle" label="CI round" />
          <UBadge v-else-if="r.info?.route" color="neutral" variant="subtle">
            Triage: {{ ROUTE_TEXT[r.info.route]
            }}<template v-if="r.info.override"> (factory: {{ r.info.override }})</template>
          </UBadge>
          <span v-else-if="r.info" class="text-xs font-normal text-muted">Triage runs…</span>
        </span>
      </UButton>
      <template #content>
        <div class="divide-y divide-default border-t border-default">
          <div v-for="rv in r.reviews" :key="rv.id" class="py-2">
            <div class="flex flex-wrap items-center gap-1 text-xs text-muted">
              {{ rv.author }}<template v-if="rv.submittedAt"> · {{ time(rv.submittedAt) }}</template>
              <a v-if="rv.url" :href="rv.url" target="_blank" rel="noopener" class="text-primary hover:underline">
                · review ↗</a
              >
              <UTooltip v-if="rv.kind" :text="rv.kindReason ?? ''" :disabled="!rv.kindReason">
                <UBadge
                  :color="rv.kind === 'spec' ? 'warning' : 'neutral'"
                  variant="subtle"
                  :label="KIND_TEXT[rv.kind]"
                />
              </UTooltip>
            </div>
            <div v-if="rv.kindReason" class="text-xs text-muted">{{ rv.kindReason }}</div>
            <MarkdownBlock v-if="rv.body.trim()" :text="rv.body" />
            <div v-if="rv.reply" class="mt-1.5 bg-primary/10 px-2.5 py-1.5">
              <span class="text-xs text-muted">Answer in the comment of the round:</span>
              <MarkdownBlock :text="rv.reply" />
            </div>
          </div>
          <div v-for="c in r.comments" :key="c.id" class="py-2">
            <div class="flex flex-wrap items-center gap-1 text-xs text-muted">
              <code v-if="c.path">{{ c.path }}<template v-if="c.line">:{{ c.line }}</template></code>
              · {{ c.author }}
              <UBadge v-if="c.earlier" color="neutral" variant="subtle" label="earlier review" />
              <UTooltip v-if="c.kind" :text="c.kindReason ?? ''" :disabled="!c.kindReason">
                <UBadge
                  :color="c.kind === 'spec' ? 'warning' : 'neutral'"
                  variant="subtle"
                  :label="KIND_TEXT[c.kind]"
                />
              </UTooltip>
            </div>
            <MarkdownBlock :text="c.body" />
            <div v-if="c.kindReason" class="text-xs text-muted">Triage: {{ c.kindReason }}</div>
            <div v-if="c.reply" class="mt-1.5 bg-primary/10 px-2.5 py-1.5">
              <span class="text-xs text-muted">Reply{{ c.repliedAt ? ' · posted on GitHub' : '' }}:</span>
              <MarkdownBlock :text="c.reply" />
            </div>
            <div v-else class="text-xs text-muted">No reply yet.</div>
          </div>
        </div>
      </template>
    </UCollapsible>
  </UCard>
</template>
