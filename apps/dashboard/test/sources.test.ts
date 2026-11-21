import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..', 'src');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

const files = walk(SRC).map((path) => ({ path, name: path.slice(SRC.length + 1), text: readFileSync(path, 'utf8') }));
const vue = files.filter((f) => f.name.endsWith('.vue'));

const styleOf = (text: string) => [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');

/** The class names in the selectors, not in the declarations or in the comments. */
function classesOf(css: string): Set<string> {
  const names = new Set<string>();
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g);
  for (const m of rules) {
    if (m[1]!.trim().startsWith('@')) continue;
    for (const c of m[1]!.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) names.add(c[1]!);
  }
  return names;
}

describe('dashboard sources', () => {
  it('has no (e as Error).message (R1)', () => {
    const bad = files.filter((f) => f.text.includes('(e as Error).message')).map((f) => f.name);
    expect(bad).toEqual([]);
  });

  it('has no non-null assertion in a .vue file', () => {
    const bad = vue.filter((f) => /\)!\.|\]!\./.test(f.text)).map((f) => f.name);
    expect(bad).toEqual([]);
  });

  it('defines no CSS class in the style blocks of two .vue files (R10)', () => {
    const owners = new Map<string, string[]>();
    for (const f of vue) for (const c of classesOf(styleOf(f.text))) owners.set(c, [...(owners.get(c) ?? []), f.name]);
    const repeated = [...owners].filter(([, list]) => list.length > 1).map(([c, list]) => `.${c}: ${list.join(', ')}`);
    expect(repeated).toEqual([]);
  });

  it('has no float in EpicToggle.vue', () => {
    const toggle = vue.find((f) => f.name.endsWith('EpicToggle.vue'))!;
    expect(styleOf(toggle.text)).not.toMatch(/float/);
  });

  it('has no hex color in the style block of LogView.vue (R12)', () => {
    const log = vue.find((f) => f.name.endsWith('LogView.vue'))!;
    expect(styleOf(log.text)).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('RunnersView.vue uses useNow(10000) and has no local timer (R5, R6)', () => {
    const runners = vue.find((f) => f.name.endsWith('RunnersView.vue'))!;
    expect(runners.text).not.toMatch(/setInterval|clearInterval|onMounted|onBeforeUnmount/);
    expect(runners.text).toContain('useNow(10000)');
  });

  it('shows the Settings link only to admins', () => {
    const menu = vue.find((f) => f.name.endsWith('UserMenu.vue'))!;
    expect(menu.text).toMatch(/if \(isAdmin\(props\.me\)\) links\.push\(\{ label: 'Settings'/);
  });

  it('loads codemirror with a dynamic import only', () => {
    const editor = vue.find((f) => f.name.endsWith('YamlEditor.vue'))!;
    expect(editor.text).toContain("import('codemirror')");
    expect(editor.text).not.toMatch(/from 'codemirror'|from '@codemirror\//);
  });
});
