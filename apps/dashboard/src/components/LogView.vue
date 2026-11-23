<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, shallowRef, triggerRef, watch } from 'vue';
import type { RunEvent, Usage } from '@ai-factory/shared';
import { cost, duration, time, tokens } from '../format';
import { appendEvent } from '../log';
import { checkSession } from '../api';

const props = defineProps<{ runId: string }>();
const emit = defineEmits<{ usage: [Usage] }>();
const open = defineModel<boolean>('open', { default: false });

const events = shallowRef<RunEvent[]>([]);
const hidden = ref(0);
type Status = 'connecting' | 'live' | 'ended' | 'reconnecting';
const STATUS_COLOR = { connecting: 'neutral', live: 'info', reconnecting: 'warning', ended: 'success' } as const;
const status = ref<Status>('connecting');
const follow = ref(true);
const box = ref<HTMLElement | null>(null);
let source: EventSource | null = null;
let queue: RunEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function flush() {
  flushTimer = null;
  let changed = false;
  let usage: Usage | null = null;
  for (const ev of queue) {
    const before = events.value.length;
    const dropped = appendEvent(events.value, ev);
    if (events.value.length === before && !dropped) continue;
    changed = true;
    hidden.value += dropped;
    if (ev.type === 'usage') usage = ev.usage;
  }
  queue = [];
  if (!changed) return;
  triggerRef(events);
  if (usage) emit('usage', usage);
  if (follow.value) void nextTick().then(() => box.value?.scrollTo({ top: box.value.scrollHeight }));
}

function stopFlush() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  queue = [];
}

function connect(runId: string) {
  source?.close();
  stopFlush();
  events.value = [];
  hidden.value = 0;
  status.value = 'connecting';
  source = new EventSource(`/api/runs/${runId}/events`);
  source.onopen = () => (status.value = 'live');
  source.onmessage = (e) => {
    queue.push(JSON.parse(e.data) as RunEvent);
    flushTimer ??= setTimeout(flush, 100);
  };
  source.addEventListener('end', () => {
    status.value = 'ended';
    source?.close();
  });
  source.onerror = () => {
    if (status.value !== 'ended') status.value = 'reconnecting';
    if (source?.readyState === EventSource.CLOSED) void checkSession();
  };
}

watch(() => props.runId, connect, { immediate: true });
watch(open, (isOpen) => {
  if (isOpen && follow.value) void nextTick().then(() => box.value?.scrollTo({ top: box.value.scrollHeight }));
});
onBeforeUnmount(() => {
  source?.close();
  stopFlush();
});

function onScroll() {
  const el = box.value;
  if (el) follow.value = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}

function text(e: RunEvent): string {
  switch (e.type) {
    case 'run.started':
      return `Run started: step ${e.step} (${e.role}), agent ${e.agent}${
        e.modelTier ? `, model ${e.model ?? 'default'} (${e.modelTier})` : ''
      }, runner ${e.runner}, round ${e.round}, attempt ${e.attempt}`;
    case 'log':
      return e.text;
    case 'message':
      return e.text;
    case 'tool.call':
      return `${e.name}  ${e.input}`;
    case 'tool.result':
      return `${e.ok ? '✓' : '✗'} ${e.name}: ${e.output}`;
    case 'usage':
      return (
        `tokens in ${tokens(e.usage.inputTokens)} · out ${tokens(e.usage.outputTokens)} · ` +
        `cache ${tokens(e.usage.cacheReadTokens)} · ${cost(e.usage.costUsd)}`
      );
    case 'artifact':
      return `artifact ${e.name} (${e.bytes} bytes)`;
    case 'finding':
      return (
        `[${e.finding.severity}] ${e.finding.title}` +
        (e.finding.file ? ` — ${e.finding.file}:${e.finding.line ?? ''}` : '') +
        (e.finding.detail ? `\n${e.finding.detail}` : '')
      );
    case 'run.finished':
      return (
        `Run finished: ${e.outcome} in ${duration(e.durationMs)} · ${cost(e.usage.costUsd)}` +
        (e.error ? ` — ${e.error}` : '')
      );
  }
}

function kind(e: RunEvent): string {
  if (e.type === 'log') return `log-${e.level}`;
  if (e.type === 'message') return `message ${e.role}`;
  if (e.type === 'tool.result') return `tool-result ${e.ok ? '' : 'failed-result'}`;
  if (e.type === 'finding') return `finding ${e.finding.severity}`;
  if (e.type === 'run.finished') return `finished-${e.outcome}`;
  return e.type.replace('.', '-');
}
</script>

<template>
  <div class="flex shrink-0 items-center gap-3">
    <UBadge :color="STATUS_COLOR[status]" variant="subtle">
      <span class="size-1.5 rounded-full bg-current" :class="{ 'animate-pulse': status === 'live' }"></span>
      {{ status }}
    </UBadge>
    <span class="text-muted">{{ events.length + hidden }} events</span>
    <UButton
      class="ml-auto"
      size="sm"
      color="neutral"
      variant="outline"
      :icon="open ? 'i-lucide-panel-left-close' : 'i-lucide-panel-left-open'"
      :label="open ? 'Close log' : 'Open log'"
      @click="open = !open"
    />
  </div>
  <div
    v-show="open"
    class="logbox absolute inset-y-0 right-full flex w-[calc(100vw-100%)] flex-col border-e border-black/40 max-sm:right-0 max-sm:w-full"
  >
    <div class="flex items-center gap-3 px-3 py-2.5">
      <span class="font-semibold">Log</span>
      <span class="text-(--log-muted)">{{ events.length + hidden }} events</span>
      <UCheckbox v-model="follow" label="follow" class="ml-auto" :ui="{ label: 'text-(--log-muted) font-normal' }" />
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        size="sm"
        aria-label="Close the log"
        class="text-(--log-text)"
        @click="open = false"
      />
    </div>
    <div ref="box" class="min-h-0 flex-1 overflow-auto pb-2.5 font-mono text-[12.5px]" @scroll="onScroll">
      <div v-if="hidden" class="line line-muted">{{ hidden }} earlier events are hidden.</div>
      <div v-if="events.length === 0" class="line line-muted">Waiting for events…</div>
      <div v-for="e in events" :key="e.seq" v-memo="[e.seq]" class="line" :class="kind(e)">
        <span class="ts">{{ time(e.ts) }}</span>
        <span class="src">{{ e.source }}</span>
        <span class="type">{{ e.type }}</span>
        <span class="text">{{ text(e) }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.logbox {
  background: var(--log-bg);
  color: var(--log-text);
}
.line {
  display: grid;
  grid-template-columns: 72px 58px 92px 1fr;
  gap: 8px;
  padding: 1px 12px;
  white-space: pre-wrap;
}
.line:hover {
  background: rgba(255, 255, 255, 0.04);
}
.ts,
.src,
.type {
  color: var(--log-muted);
}
.line-muted {
  color: var(--log-muted);
  display: block;
}
.tool-call .text {
  color: var(--log-tool);
}
.tool-result .text {
  color: var(--log-result);
}
.log-error .text,
.finished-failed .text {
  color: var(--log-error);
}
.log-warn .text,
.finished-interrupted .text,
.finished-cancelled .text {
  color: var(--log-warn);
}
.usage .text {
  color: var(--log-usage);
}
.finding .text {
  color: var(--log-finding);
}
.run-started .text,
.finished-succeeded .text {
  color: var(--log-ok);
  font-weight: 600;
}
/* These rules have a higher specificity (0,3,0), so they come after the rules of (0,2,0). */
.message.assistant .text {
  color: var(--log-strong);
}
.message.system .text {
  color: var(--log-system);
  font-style: italic;
}
.tool-result.failed-result .text {
  color: var(--log-error);
}
.finding.blocking .text {
  color: var(--log-error);
  font-weight: 600;
}
.src:empty {
  display: none;
}
@media (max-width: 640px) {
  .line {
    grid-template-columns: 64px 1fr;
  }
  .src,
  .type {
    display: none;
  }
}
</style>
