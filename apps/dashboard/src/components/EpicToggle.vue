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
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin-left: -2px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted, inherit);
}
</style>
