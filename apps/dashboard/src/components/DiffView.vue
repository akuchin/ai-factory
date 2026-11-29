<script setup lang="ts">
import { computed } from 'vue';
import { diffRows, patchRows } from '../settings';

const props = defineProps<{ before?: string; after?: string; patch?: string }>();

const ROW = {
  add: { sign: '+ ', class: 'bg-success/10 text-success' },
  remove: { sign: '- ', class: 'bg-error/10 text-error' },
  same: { sign: '  ', class: 'text-muted' },
};

const rows = computed(() =>
  props.patch !== undefined ? patchRows(props.patch) : diffRows(props.before ?? '', props.after ?? ''),
);
</script>

<template>
  <div class="font-mono text-[12.5px]">
    <pre
      v-for="(r, i) in rows"
      :key="i"
      class="px-2 break-all whitespace-pre-wrap"
      :class="ROW[r.kind].class"
    >{{ ROW[r.kind].sign }}{{ r.text }}</pre>
  </div>
</template>
