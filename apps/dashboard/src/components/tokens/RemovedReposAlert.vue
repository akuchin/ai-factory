<script setup lang="ts">
defineProps<{ repos: string[]; action: 'save' | 'regeneration' }>();
</script>

<template>
  <UAlert
    v-if="repos.length > 0"
    color="warning"
    variant="subtle"
    :title="`The ${action} removes these repositories from the token: ${repos.join(', ')}.`"
    description="They are not in the factory, or you have no access to them."
  />
</template>
