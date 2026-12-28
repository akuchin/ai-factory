<script setup lang="ts">
import { ref, watchEffect } from 'vue';
import { errorText } from '../format';
import { mermaidSource, renderMarkdown, renderMermaid } from '../markdown';
import { useDark } from '@vueuse/core';

const props = defineProps<{ text: string; mermaid?: boolean; markBrokenImages?: boolean }>();

const dark = useDark();
const html = ref('');
const error = ref<string | null>(null);

watchEffect(async () => {
  error.value = null;
  if (!props.mermaid) {
    html.value = renderMarkdown(props.text);
    return;
  }
  const source = mermaidSource(props.text);
  try {
    html.value = await renderMermaid(source, dark.value);
  } catch (e) {
    document.querySelectorAll('[id^="dmmd-"]').forEach((el) => {
      el.remove();
    });
    error.value = errorText(e);
    html.value = '';
  }
});

function markBrokenImage(event: Event) {
  const image = event.target;
  if (!props.markBrokenImages || !(image instanceof HTMLImageElement)) return;
  const name = image.alt || 'image';
  image.replaceWith(document.createTextNode(`[Screenshot not available: ${name}: cannot be loaded]`));
}
</script>

<template>
  <div v-if="error" class="flex flex-col gap-1.5">
    <UBadge color="error" variant="subtle" label="The diagram is not correct" class="self-start" />
    <pre class="bg-elevated p-2 font-mono text-[12.5px] whitespace-pre-wrap">{{ mermaidSource(text) }}</pre>
    <pre class="bg-error/10 p-2 font-mono text-[12.5px] whitespace-pre-wrap text-error">{{ error }}</pre>
  </div>
  <div v-else-if="mermaid" class="diagram overflow-x-auto text-center" v-html="html"></div>
  <div v-else class="md min-w-0 wrap-break-word" v-html="html" @error.capture="markBrokenImage"></div>
</template>

<style scoped>
/* Tailwind preflight removes all default styles of the elements, and the app has no typography plugin. */
.md :deep(:where(p, ul, ol, pre, table, blockquote, hr, h1, h2, h3, h4, h5, h6)) {
  margin: 0.5em 0;
}
.md > :deep(:first-child) {
  margin-top: 0;
}
.md > :deep(:last-child) {
  margin-bottom: 0;
}
.md :deep(:where(h1, h2, h3, h4, h5, h6)) {
  color: var(--ui-text-highlighted);
  font-weight: 600;
  line-height: 1.3;
}
.md :deep(h1) {
  font-size: 20px;
  margin-top: 0.6em;
}
.md :deep(h2) {
  font-size: 16px;
  margin-top: 0.75em;
}
.md :deep(h3) {
  font-size: 14px;
}
.md :deep(:where(h4, h5, h6)) {
  font-size: 13px;
}
.md :deep(strong) {
  color: var(--ui-text-highlighted);
  font-weight: 600;
}
.md :deep(img) {
  max-width: 100%;
  height: auto;
}
.md :deep(a) {
  color: var(--ui-primary);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.md :deep(ul) {
  list-style: disc;
  padding-left: 1.5em;
}
.md :deep(ul ul) {
  list-style: circle;
}
.md :deep(ol) {
  list-style: decimal;
  padding-left: 1.5em;
}
.md :deep(li) {
  margin: 0.15em 0;
}
.md :deep(li::marker) {
  color: var(--ui-text-muted);
}
.md :deep(li > :where(ul, ol, p)) {
  margin: 0.15em 0;
}
.md :deep(code) {
  font-family: var(--font-mono);
  font-size: 0.9em;
  background: var(--ui-bg-elevated);
  padding: 0.1em 0.3em;
}
.md :deep(pre) {
  background: var(--ui-bg-elevated);
  border: 1px solid var(--ui-border-muted);
  padding: 8px 10px;
  overflow-x: auto;
  font-size: 12.5px;
  line-height: 1.5;
}
.md :deep(pre code) {
  background: none;
  padding: 0;
  font-size: inherit;
}
.md :deep(blockquote) {
  border-left: 3px solid var(--ui-border-accented);
  padding-left: 10px;
  color: var(--ui-text-muted);
}
.md :deep(hr) {
  border-top: 1px solid var(--ui-border);
}
.md :deep(table) {
  display: block;
  max-width: 100%;
  overflow-x: auto;
  border-collapse: collapse;
}
.md :deep(:where(th, td)) {
  padding: 4px 8px;
  border: 1px solid var(--ui-border);
  text-align: left;
  vertical-align: top;
}
.md :deep(th) {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
  font-weight: 600;
}
.diagram :deep(svg) {
  display: inline-block;
  max-width: 100%;
  height: auto;
}
</style>
