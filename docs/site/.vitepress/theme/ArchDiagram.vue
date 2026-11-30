<script setup lang="ts">
import { withBase } from 'vitepress';

const props = defineProps<{ name: string; alt: string }>();
const light = withBase(`/arch/${props.name}.svg`);
const dark = withBase(`/arch/${props.name}.dark.svg`);
const interactive = withBase(`/arch/${props.name}.html`);
</script>

<template>
  <figure class="arch-diagram">
    <a :href="interactive" target="_blank" rel="noopener">
      <img class="only-light" :src="light" :alt="alt">
      <img class="only-dark" :src="dark" :alt="alt">
    </a>
    <figcaption>
      <a :href="interactive" target="_blank" rel="noopener">Open the interactive view ↗</a>
    </figcaption>
  </figure>
</template>
