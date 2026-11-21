<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{ modelValue: string; readOnly?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [text: string] }>();

const host = ref<HTMLElement | null>(null);
let view: InstanceType<typeof import('codemirror').EditorView> | null = null;
let gone = false;

onMounted(async () => {
  // Dynamic import: CodeMirror stays out of the main bundle and loads only on the settings page.
  const [{ EditorView, basicSetup }, { yaml }, { EditorState }, { yamlEditorTheme }] = await Promise.all([
    import('codemirror'),
    import('@codemirror/lang-yaml'),
    import('@codemirror/state'),
    import('../yaml-editor-theme'),
  ]);
  if (gone || !host.value) return;
  view = new EditorView({
    parent: host.value,
    doc: props.modelValue,
    extensions: [
      basicSetup,
      yaml(),
      yamlEditorTheme(EditorView),
      EditorState.readOnly.of(props.readOnly === true),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) emit('update:modelValue', u.state.doc.toString());
      }),
    ],
  });
});

watch(
  () => props.modelValue,
  (text) => {
    if (view && text !== view.state.doc.toString()) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    }
  },
);

onBeforeUnmount(() => {
  gone = true;
  view?.destroy();
});
</script>

<template>
  <div ref="host" class="yaml-editor"></div>
</template>

<style scoped>
.yaml-editor :deep(.cm-editor) {
  border: 1px solid var(--border, #ccc);
  border-radius: var(--radius);
  max-height: 70vh;
}
.yaml-editor :deep(.cm-scroller) {
  overflow: auto;
}
</style>
