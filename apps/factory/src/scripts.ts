import { readFactoryFile } from './templates';

const SCRIPTS_DIR = new URL('../scripts/', import.meta.url);
const PLACEHOLDER = /\{\{([A-Z_][A-Z0-9_]*)\}\}/g;

export function readScript(name: string): string {
  return readFactoryFile(SCRIPTS_DIR, name);
}

export function renderTemplate(name: string, text: string, vars: Record<string, string | number> = {}): string {
  const unused = new Set(Object.keys(vars));
  const out = text.replace(PLACEHOLDER, (_m, key: string) => {
    if (!Object.hasOwn(vars, key)) throw new Error(`The factory script ${name} has no value for {{${key}}}.`);
    unused.delete(key);
    return String(vars[key]);
  });
  if (unused.size) throw new Error(`The factory script ${name} does not use ${[...unused].join(', ')}.`);
  return out;
}

export function loadScript(name: string, vars: Record<string, string | number> = {}): string {
  return renderTemplate(name, readScript(name), vars);
}
