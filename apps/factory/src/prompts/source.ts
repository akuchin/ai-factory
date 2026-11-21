import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export interface PromptFile {
  id: string;
  version: string;
  text: string;
}

export interface PromptSource {
  get(id: string): Promise<PromptFile>;
}

export class PromptError extends Error {}

export const FACTORY_PROMPTS_DIR = fileURLToPath(new URL('../../prompts/', import.meta.url));

export const fileOf = (id: string): string => (id === 'inputs' ? 'inputs.yaml' : `${id}.md`);

export function promptFile(id: string, text: string): PromptFile {
  return { id, version: createHash('sha256').update(text).digest('hex').slice(0, 12), text };
}

export class FilePromptSource implements PromptSource {
  constructor(private readonly dir: string = FACTORY_PROMPTS_DIR) {}

  async get(id: string): Promise<PromptFile> {
    if (!/^[a-z]+(\/[a-z]+)?$/.test(id)) throw new PromptError(`The prompt ID "${id}" is not correct.`);
    try {
      return promptFile(id, await readFile(`${this.dir}/${fileOf(id)}`, 'utf8'));
    } catch {
      throw new PromptError(`The prompt file ${fileOf(id)} is not in ${this.dir}.`);
    }
  }
}
