<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, shallowRef, triggerRef, watch } from 'vue';
import type { RunEvent, Usage } from '@ai-factory/shared';
import { cost, duration, time, tokens } from '../format';
import { appendEvent } from '../log';
import { checkSession } from '../api';

const props = defineProps<{ runId: string; fill?: boolean }>();
const emit = defineEmits<{ usage: [Usage] }>();

const events = shallowRef<RunEvent[]>([]);
const hidden = ref(0);
const status = ref<'connecting' | 'live' | 'ended' | 'reconnecting'>('connecting');
const follow = ref(true);
const box = ref<HTMLElement | null>(null);
let source: EventSource | null = null;
// The server sends the full log at the connect and then bursts of events. Each SSE message is a separate task,
// so a render for each message renders all lines again for each event of a burst.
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
  // EventSource sends Last-Event-ID after a lost connection. The server continues from there.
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
  <div class="log-wrap" :class="{ fill }">
    <div class="log-head">
      <span class="badge" :class="{ info: status === 'live', warn: status === 'reconnecting', ok: status === 'ended' }">
        <span class="dot" :class="{ live: status === 'live' }"></span>{{ status }}
      </span>
      <span class="sub">{{ events.length + hidden }} events</span>
      <label class="sub follow"><input v-model="follow" type="checkbox"> follow</label>
    </div>
    <div ref="box" class="logbox" @scroll="onScroll">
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
.log-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.log-wrap.fill {
  flex: 1;
  min-height: 0;
}
.log-head {
  display: flex;
  align-items: center;
  gap: 12px;
}
.follow {
  margin-left: auto;
  display: flex;
  gap: 4px;
  align-items: center;
}
.logbox {
  background: var(--log-bg);
  color: var(--log-text);
  font-family: var(--mono);
  font-size: 12.5px;
  border-radius: var(--radius);
  padding: 10px 0;
  height: 460px;
  overflow: auto;
}
.log-wrap.fill .logbox {
  height: auto;
  flex: 1;
  min-height: 0;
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
