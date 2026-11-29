<script setup lang="ts">
defineProps<{ busy: boolean }>();
const emit = defineEmits<{ load: [] }>();
</script>

<template>
  <UAlert
    color="error"
    variant="subtle"
    title="The file changed after you loaded it."
    :actions="[
      { label: 'Load the new file', color: 'error', variant: 'outline', disabled: busy, onClick: () => emit('load') },
    ]"
  />
</template>
