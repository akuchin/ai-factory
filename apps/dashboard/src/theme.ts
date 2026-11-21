import { computed, ref, watchEffect } from 'vue';
import { readStored, writeStored } from './storage';

export type Theme = 'light' | 'dark';
export type ThemeChoice = 'system' | Theme;

// The inline script in index.html reads the same key before the first paint.
const THEME_KEY = 'theme';

export function parseThemeChoice(value: string | null): ThemeChoice {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function resolveTheme(choice: ThemeChoice, systemDark: boolean): Theme {
  if (choice !== 'system') return choice;
  return systemDark ? 'dark' : 'light';
}

export const themeChoice = ref<ThemeChoice>('system');
const systemDark = ref(false);
export const theme = computed(() => resolveTheme(themeChoice.value, systemDark.value));

// As UColorModeButton of Nuxt UI: the button has no "system" state. After the first click the theme
// stops following the system.
export function toggleTheme(): void {
  themeChoice.value = theme.value === 'dark' ? 'light' : 'dark';
  writeStored(THEME_KEY, themeChoice.value);
}

export function initTheme(): void {
  themeChoice.value = parseThemeChoice(readStored(THEME_KEY));
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  systemDark.value = media.matches;
  media.addEventListener('change', (e) => {
    systemDark.value = e.matches;
  });
  watchEffect(() => {
    document.documentElement.dataset.theme = theme.value;
  });
}
