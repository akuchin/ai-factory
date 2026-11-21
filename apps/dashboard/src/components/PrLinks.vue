<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import type { TaskDto } from '@ai-factory/shared';

/**
 * All PRs of a task: the PR of the main repository first, then the PRs of the "with" repositories.
 * "buttons": one button. With more than one PR, the button opens a list.
 */
const props = defineProps<{ task: TaskDto; buttons?: boolean }>();

const shortName = (repo: string) => repo.split('/')[1] ?? repo;

const links = computed(() => {
  const t = props.task;
  const many = t.withPrs.length > 0 && (t.prUrl !== null || t.withPrs.length > 1);
  const all: { key: string; url: string; text: string; title: string }[] = [];
  if (t.prUrl && t.prNumber !== null) {
    all.push({
      key: t.repo,
      url: t.prUrl,
      text: many ? `${shortName(t.repo)}#${t.prNumber}` : `#${t.prNumber}`,
      title: `${t.repo}#${t.prNumber}`,
    });
  }
  for (const w of t.withPrs) {
    all.push({ key: w.repo, url: w.url, text: `${shortName(w.repo)}#${w.number}`, title: `${w.repo}#${w.number}` });
  }
  return all;
});
const single = computed(() => (links.value.length === 1 ? links.value[0] : undefined));

// The menu is in <body> with a fixed position: the table box has overflow and would cut it.
const open = ref(false);
const pos = ref({ top: 0, right: 0 });
const trigger = ref<HTMLButtonElement | null>(null);
const menu = ref<HTMLElement | null>(null);

function close() {
  if (!open.value) return;
  open.value = false;
  window.removeEventListener('pointerdown', onOutside, true);
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('scroll', close, true);
  window.removeEventListener('resize', close);
}
function onOutside(e: Event) {
  const target = e.target as Node;
  if (!menu.value?.contains(target) && !trigger.value?.contains(target)) close();
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    close();
    trigger.value?.focus();
  }
}
function toggle() {
  if (open.value) return close();
  if (!trigger.value) return;
  const r = trigger.value.getBoundingClientRect();
  pos.value = { top: r.bottom + 4, right: window.innerWidth - r.right };
  open.value = true;
  window.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('keydown', onKey);
  window.addEventListener('scroll', close, true);
  window.addEventListener('resize', close);
}
onBeforeUnmount(close);
</script>

<template>
  <template v-if="links.length">
    <template v-if="buttons">
      <a v-if="single" :href="single.url" :title="single.title" target="_blank" rel="noopener" class="button small-btn"
        >PR {{ single.text }} ↗</a
      >
      <template v-else>
        <button
          ref="trigger"
          type="button"
          class="small-btn"
          aria-haspopup="menu"
          :aria-expanded="open"
          @click="toggle"
        >
          {{ links.length }} PRs ▾
        </button>
        <Teleport to="body">
          <div
            v-if="open"
            ref="menu"
            class="pr-menu"
            role="menu"
            :style="{ top: `${pos.top}px`, right: `${pos.right}px` }"
          >
            <a
              v-for="l in links"
              :key="l.key"
              :href="l.url"
              :title="l.title"
              target="_blank"
              rel="noopener"
              role="menuitem"
              @click="close"
              >{{ l.text }} ↗</a
            >
          </div>
        </Teleport>
      </template>
    </template>
    <span v-else class="pr-links">
      <a v-for="l in links" :key="l.key" :href="l.url" :title="l.title" target="_blank" rel="noopener"
        >{{ l.text }} ↗</a
      >
    </span>
  </template>
</template>

<style scoped>
.pr-links {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px 10px;
}
.pr-menu {
  position: fixed;
  z-index: 50;
  display: flex;
  flex-direction: column;
  min-width: 200px;
  padding: 4px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.12);
}
.pr-menu a {
  padding: 6px 10px;
  border-radius: var(--radius);
  font-size: 13px;
  white-space: nowrap;
  text-decoration: none;
}
.pr-menu a:hover,
.pr-menu a:focus-visible {
  background: var(--surface-2);
}
</style>
