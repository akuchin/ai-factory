import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export interface PromptFile {
  /** For example "contract/code". */
  id: string;
  /** A file source uses the start of the SHA-256 hash of the file. */
  version: string;
  text: string;
}

/** A later source, for example LangSmith, must give a fixed version, not "latest". */
export interface PromptSource {
  get(id: string): Promise<PromptFile>;
}

export class PromptError extends Error {}

/** They change only with the factory code. */
export const FACTORY_PROMPTS_DIR = fileURLToPath(new URL('../../prompts/', import.meta.url));

/** The texts of the input files are data, not a template. */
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
