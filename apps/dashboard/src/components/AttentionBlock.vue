<script setup lang="ts">
import { computed } from 'vue';
import { ATTENTION_TITLES, type AttentionDto } from '@ai-factory/shared';

const props = defineProps<{ attention: AttentionDto | null }>();

const color = computed(() => {
  if (props.attention?.reason === 'failed') return 'error';
  if (props.attention?.reason === 'pr_review') return 'success';
  return 'warning';
});
</script>

<template>
  <UAlert v-if="attention" :color="color" variant="subtle" :title="ATTENTION_TITLES[attention.reason]">
    <template v-if="attention.details.length > 0" #description>
      <ul class="list-disc pl-4">
        <li v-for="(d, i) in attention.details" :key="i" class="break-words">{{ d }}</li>
      </ul>
    </template>
  </UAlert>
</template>
