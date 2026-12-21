import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TEMPLATES_DIR = new URL('../templates/', import.meta.url);

export function readFactoryFile(dir: URL, name: string): string {
  try {
    return readFileSync(new URL(name, dir), 'utf8');
  } catch (err) {
    throw new Error(`The factory file ${name} is not in ${fileURLToPath(dir)}.`, { cause: err });
  }
}

export function readTemplate(name: string): string {
  return readFactoryFile(TEMPLATES_DIR, name);
}
