import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import Mustache from 'mustache';

/** One prompt template: a Mustache text. */
export interface PromptTemplate {
  /** The ID, for example "contract/code". A file source reads <id>.mustache. */
  id: string;
  /** The version of the text. A file source uses the start of the SHA-256 hash of the file. */
  version: string;
  /** The first comment of the template, for example {{! The contract of the code step. }} */
  description: string;
  text: string;
}

/**
 * The place where the templates come from. The file source is the only one now.
 * A later source, for example LangSmith, must give a fixed version, not "latest".
 */
export interface PromptSource {
  get(id: string): Promise<PromptTemplate>;
}

export class PromptError extends Error {}

/**
 * Makes a template from the text of a file. The text starts with a Mustache comment that tells what the template contains.
 * The comment is not in the prompt: Mustache removes it with its line.
 */
export function parseTemplateFile(id: string, content: string): PromptTemplate {
  let first: unknown;
  try {
    first = Mustache.parse(content)[0];
  } catch (err) {
    throw new PromptError(`The prompt "${id}": the Mustache text is not correct: ${(err as Error).message}`);
  }
  const [type, value] = Array.isArray(first) ? (first as string[]) : [];
  const description = type === '!' ? (value ?? '').replace(/\s+/g, ' ').trim() : '';
  if (!description) throw new PromptError(`The prompt "${id}" must start with a comment that tells what it contains, for example {{! The contract of the code step. }}`);
  const version = createHash('sha256').update(content).digest('hex').slice(0, 12);
  return { id, version, description, text: content };
}

/** The templates in apps/factory/prompts. They change only with the factory code. */
export const FACTORY_PROMPTS_DIR = fileURLToPath(new URL('../../prompts/', import.meta.url));

export class FilePromptSource implements PromptSource {
  constructor(private readonly dir: string = FACTORY_PROMPTS_DIR) {}

  async get(id: string): Promise<PromptTemplate> {
    if (!/^[a-z]+(\/[a-z]+)?$/.test(id)) throw new PromptError(`The prompt ID "${id}" is not correct.`);
    let content: string;
    try {
      content = await readFile(`${this.dir}/${id}.mustache`, 'utf8');
    } catch {
      throw new PromptError(`The prompt file ${id}.mustache is not in ${this.dir}.`);
    }
    return parseTemplateFile(id, content);
  }
}
