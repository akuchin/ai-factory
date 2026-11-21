import { ref } from 'vue';
import { readStored, writeStored } from '../storage';

// index.html reads the same key and the same values before the first paint. Change them together.
const THEME_KEY = 'theme-preset';

export const THEMES = [
  { id: 'github', label: 'GitHub' },
  { id: 'catppuccin', label: 'Catppuccin' },
  { id: 'nord', label: 'Nord' },
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];

function readTheme(): ThemeId {
  const v = readStored(THEME_KEY);
  return THEMES.some((t) => t.id === v) ? (v as ThemeId) : 'github';
}

const theme = ref<ThemeId>(readTheme());

export function useTheme() {
  function setTheme(id: ThemeId) {
    theme.value = id;
    document.documentElement.dataset.theme = id;
    writeStored(THEME_KEY, id);
  }
  return { theme, setTheme };
}
