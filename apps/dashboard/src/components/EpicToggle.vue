<script setup lang="ts">
defineProps<{ open: boolean }>();
defineEmits<{ toggle: [] }>();
</script>

<template>
  <button
    class="chevron"
    type="button"
    :aria-expanded="open"
    :aria-label="open ? 'Hide stories' : 'Show stories'"
    @click.stop.prevent="$emit('toggle')"
  >
    {{ open ? '▾' : '▸' }}
  </button>
</template>

<style scoped>
.chevron {
  float: left;
  min-width: 32px;
  min-height: 32px;
  margin: -6px 4px -6px -8px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted, inherit);
}
</style>
