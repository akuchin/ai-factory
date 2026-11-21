<script setup lang="ts">
defineProps<{ open: boolean }>();
defineEmits<{ toggle: [] }>();
</script>

<template>
  <UButton
    :icon="open ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
    color="neutral"
    variant="ghost"
    size="xs"
    square
    class="-ml-0.5"
    :aria-expanded="open"
    :aria-label="open ? 'Hide stories' : 'Show stories'"
    @click.stop.prevent="$emit('toggle')"
  />
</template>
