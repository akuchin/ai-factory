<script setup lang="ts">
import { ref, watchEffect } from 'vue';
import { errorText } from '../format';
import { mermaidSource, renderMarkdown, renderMermaid } from '../markdown';
import { theme } from '../theme';

/** A Mermaid block shows as a diagram, and also as source if the diagram is not correct. */
const props = defineProps<{ text: string; mermaid?: boolean }>();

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
    html.value = await renderMermaid(source, theme.value);
  } catch (e) {
    // Mermaid leaves an error element in the page after a failed render.
    document.querySelectorAll('[id^="dmmd-"]').forEach((el) => {
      el.remove();
    });
    error.value = errorText(e);
    html.value = '';
  }
});
</script>

<template>
  <div v-if="error" class="mermaid-error">
    <div class="badge bad">The diagram is not correct</div>
    <pre>{{ mermaidSource(text) }}</pre>
    <pre class="msg">{{ error }}</pre>
  </div>
  <div v-else class="md" :class="{ diagram: mermaid }" v-html="html"></div>
</template>

<style scoped>
.md :deep(p),
.md :deep(ul),
.md :deep(ol),
.md :deep(table),
.md :deep(pre),
.md :deep(blockquote) {
  margin: 0;
}
.md :deep(h1) {
  font-size: 20px;
  margin: 4px 0;
}
.md :deep(h2) {
  font-size: 16px;
  margin: 6px 0 2px;
}
.md :deep(h3) {
  font-size: 14px;
  margin: 4px 0 2px;
}
.md :deep(pre) {
  background: var(--surface-2);
  padding: 8px 10px;
  border-radius: var(--radius);
  overflow: auto;
  font-size: 12.5px;
}
.md :deep(code) {
  background: var(--surface-2);
  padding: 0 3px;
  border-radius: var(--radius);
}
.md :deep(pre code) {
  background: none;
  padding: 0;
}
.md :deep(blockquote) {
  border-left: 3px solid var(--border);
  padding-left: 10px;
  color: var(--muted);
}
.md :deep(th),
.md :deep(td) {
  padding: 4px 8px;
  border: 1px solid var(--border);
}
.md :deep(ul),
.md :deep(ol) {
  padding-left: 22px;
}
.diagram {
  overflow-x: auto;
  text-align: center;
}
.diagram :deep(svg) {
  max-width: 100%;
  height: auto;
}
.mermaid-error pre {
  white-space: pre-wrap;
  font-size: 12.5px;
  margin: 6px 0 0;
  background: var(--surface-2);
  padding: 8px;
  border-radius: var(--radius);
}
.mermaid-error .msg {
  color: var(--bad);
  background: var(--bad-soft);
}
</style>
