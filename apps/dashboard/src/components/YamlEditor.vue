<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{ modelValue: string; readOnly?: boolean; schema?: Record<string, unknown> }>();
const emit = defineEmits<{ 'update:modelValue': [text: string] }>();

const host = ref<HTMLElement | null>(null);
let view: InstanceType<typeof import('codemirror').EditorView> | null = null;
let gone = false;
let schemaSlot: InstanceType<typeof import('@codemirror/state').Compartment> | null = null;

async function schemaExtension(schema: Record<string, unknown> | undefined) {
  if (!schema) return [];
  const { yamlSchema } = await import('../yaml-schema-extension');
  return yamlSchema(schema);
}

onMounted(async () => {
  const [{ EditorView, basicSetup }, { yaml }, { EditorState, Compartment }, { yamlEditorTheme }] = await Promise.all([
    import('codemirror'),
    import('@codemirror/lang-yaml'),
    import('@codemirror/state'),
    import('../yaml-editor-theme'),
  ]);
  const initial = await schemaExtension(props.schema);
  if (gone || !host.value) return;
  schemaSlot = new Compartment();
  view = new EditorView({
    parent: host.value,
    doc: props.modelValue,
    extensions: [
      basicSetup,
      yaml(),
      yamlEditorTheme(EditorView),
      schemaSlot.of(initial),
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

watch(
  () => props.schema,
  async (schema) => {
    const extension = await schemaExtension(schema);
    if (view && schemaSlot && schema === props.schema) view.dispatch({ effects: schemaSlot.reconfigure(extension) });
  },
);

onBeforeUnmount(() => {
  gone = true;
  view?.destroy();
});
</script>

<template>
  <div ref="host"></div>
</template>
