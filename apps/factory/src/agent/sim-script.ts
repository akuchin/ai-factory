export type SimKey = 'plan' | 'spec' | 'code' | 'review' | 'qa' | 'check' | 'pr' | 'merge' | 'ci';
interface SimOutcomes {
  plan: 'task' | 'epic' | 'bigplan' | 'questions';
  spec: 'ok' | 'questions' | 'mermaid' | 'fail';
  code: 'ok' | 'fail' | 'blocked' | 'needs_repos';
  review: 'approve' | 'changes';
  qa: 'approve' | 'changes';
  check: 'ok' | 'fail';
  pr: 'none' | 'prreview' | 'prspec' | 'prreply';
  merge: 'clean' | 'dirty';
  ci: 'pass' | 'fail' | 'pending';
}
export type SimScript = { [K in SimKey]?: SimOutcomes[K][] };
type SimParse = { ok: true; script: SimScript } | { ok: false; error: string };

interface KeySpec {
  outcomes: readonly string[];
  aliases: Record<string, string>;
  default: string;
}

const KEYS: { [K in SimKey]: KeySpec } = {
  plan: { outcomes: ['task', 'epic', 'bigplan', 'questions'], aliases: {}, default: 'task' },
  spec: { outcomes: ['ok', 'questions', 'mermaid', 'fail'], aliases: {}, default: 'ok' },
  code: { outcomes: ['ok', 'fail', 'blocked', 'needs_repos'], aliases: {}, default: 'ok' },
  review: { outcomes: ['approve', 'changes'], aliases: { ok: 'approve' }, default: 'approve' },
  qa: { outcomes: ['approve', 'changes'], aliases: { ok: 'approve' }, default: 'approve' },
  check: { outcomes: ['ok', 'fail'], aliases: {}, default: 'ok' },
  pr: { outcomes: ['none', 'prreview', 'prspec', 'prreply'], aliases: {}, default: 'none' },
  merge: { outcomes: ['clean', 'dirty'], aliases: {}, default: 'clean' },
  ci: { outcomes: ['pass', 'fail', 'pending'], aliases: {}, default: 'pass' },
};
const KEY_NAMES = Object.keys(KEYS) as SimKey[];

const MARKERS: { name: string; key: SimKey; items: string[]; tail: string | null }[] = [
  { name: 'epic', key: 'plan', items: [], tail: 'epic' },
  { name: 'planquestions', key: 'plan', items: ['questions'], tail: 'epic' },
  { name: 'bigplan', key: 'plan', items: [], tail: 'bigplan' },
  { name: 'specfail', key: 'spec', items: ['fail'], tail: 'ok' },
  { name: 'questions', key: 'spec', items: ['questions'], tail: 'ok' },
  { name: 'mermaid', key: 'spec', items: ['mermaid'], tail: 'ok' },
  { name: 'blocked', key: 'code', items: ['blocked'], tail: null },
  { name: 'needsrepos', key: 'code', items: ['needs_repos'], tail: 'ok' },
  { name: 'fail', key: 'code', items: ['fail'], tail: 'ok' },
  { name: 'review', key: 'review', items: ['changes'], tail: 'approve' },
  { name: 'loop', key: 'review', items: [], tail: 'changes' },
  { name: 'qa', key: 'qa', items: ['changes'], tail: 'ok' },
  { name: 'check', key: 'check', items: ['fail'], tail: 'ok' },
  { name: 'prreview', key: 'pr', items: [], tail: 'prreview' },
  { name: 'prspec', key: 'pr', items: [], tail: 'prspec' },
  { name: 'prreply', key: 'pr', items: [], tail: 'prreply' },
  { name: 'cifail', key: 'ci', items: ['fail'], tail: null },
  { name: 'conflict', key: 'merge', items: [], tail: 'dirty' },
];

const BLOCK = /```sim[ \t]*\r?\n([\s\S]*?)```/g;
const MARKER = /\bsim:([a-z]+)\b/g;

function fromMarkers(text: string): SimScript {
  const found = new Set<string>();
  for (const m of text.matchAll(MARKER)) found.add(m[1] ?? '');
  const script: Record<string, string[]> = {};
  for (const marker of MARKERS) {
    if (!found.has(marker.name)) continue;
    const list = script[marker.key] ?? [];
    list.push(...marker.items);
    script[marker.key] = list;
  }
  for (const key of Object.keys(script)) {
    const list = script[key] ?? [];
    const lastMarker = MARKERS.filter((m) => m.key === key && found.has(m.name)).pop();
    if (lastMarker?.tail) list.push(lastMarker.tail);
    while (list.length > 1 && list[list.length - 1] === list[list.length - 2]) list.pop();
  }
  return script as SimScript;
}

function parseBlock(block: string): SimParse {
  const script: Record<string, string[]> = {};
  const lines = block.split(/\r?\n/);
  for (const [i, raw] of lines.entries()) {
    const fail = (why: string): SimParse => ({
      ok: false,
      error: `sim block, line ${i + 1}: ${why}: ${raw.trim()}`,
    });
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) return fail('no ":" in the line');
    const key = line.slice(0, colon).trim();
    const spec = (KEYS as Record<string, KeySpec | undefined>)[key];
    if (!spec) return fail(`unknown key "${key}" (${KEY_NAMES.join(', ')})`);
    if (key in script) return fail(`duplicate key "${key}"`);
    const value = line.slice(colon + 1).trim();
    const list = value.startsWith('[') && value.endsWith(']');
    const items = (list ? value.slice(1, -1).split(',') : [value]).map((s) => s.trim());
    if (items.length === 1 && items[0] === '') return fail(`empty value for "${key}"`);
    const out: string[] = [];
    for (const item of items) {
      const outcome = spec.aliases[item] ?? item;
      if (!spec.outcomes.includes(outcome)) {
        const shown = [...spec.outcomes.slice(0, 1), ...Object.keys(spec.aliases), ...spec.outcomes.slice(1)];
        return fail(`unknown outcome "${item}" for "${key}" (${shown.join(', ')})`);
      }
      out.push(outcome);
    }
    script[key] = out;
  }
  return { ok: true, script: script as SimScript };
}

export function parseSimScript(text: string): SimParse {
  const blocks = [...text.matchAll(BLOCK)];
  if (blocks.length > 1) return { ok: false, error: 'sim block: more than one sim block in the text' };
  const outside = text.replace(BLOCK, '');
  const script = fromMarkers(outside);
  if (blocks[0]) {
    const parsed = parseBlock(blocks[0][1] ?? '');
    if (!parsed.ok) return parsed;
    Object.assign(script, parsed.script);
  }
  return { ok: true, script };
}

export function simOutcome<K extends SimKey>(script: SimScript, key: K, index: number): SimOutcomes[K] {
  const list = script[key] as SimOutcomes[K][] | undefined;
  if (!list?.length) return KEYS[key].default as SimOutcomes[K];
  return list[Math.min(Math.max(index, 0), list.length - 1)] as SimOutcomes[K];
}

export function formatSimScript(script: SimScript): string {
  const lines = KEY_NAMES.flatMap((key) => {
    const list = script[key];
    if (!list?.length) return [];
    return [`${key}: ${list.length === 1 ? list[0] : `[${list.join(', ')}]`}`];
  });
  return lines.length ? `\`\`\`sim\n${lines.join('\n')}\n\`\`\`` : '';
}
