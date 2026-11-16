import type { StepRole } from '@ai-factory/shared';
import Mustache from 'mustache';
import { FilePromptSource, PromptError, type PromptSource, type PromptTemplate } from './source';
import { LIST_ITEM_VARS, type PromptContext, PromptVars, toVars, type VarName } from './vars';

/**
 * The templates of the factory. "run" puts the parts in order with Mustache partials.
 * The contract parts tell the files, the result format, and the rules. A project cannot change them.
 */
const PARTIALS = ['common', 'inputs', 'contract', 'with', 'notes'] as const;
const FACTORY_IDS = ['run', 'common', 'inputs', 'with', 'notes', 'contract/spec', 'contract/code', 'contract/check'] as const;
/** The role files. `instructions` of a project replaces the role file of its step. */
const ROLE_IDS = ['role/spec', 'role/code', 'role/review', 'role/qa'] as const;
/** The variables with the text of the project. Only "run" inserts them, and the service never renders them as a template. */
const RUN_ONLY: VarName[] = ['roleText', 'extraInstructions'];

const CONTRACT_OF: Record<StepRole, string> = {
  spec: 'contract/spec',
  code: 'contract/code',
  review: 'contract/check',
  qa: 'contract/check',
};

/** No HTML escape: a prompt is plain text, and "/" or '"' must stay as they are. */
const RENDER_OPTIONS = { escape: (s: string) => s };

export interface RenderedPrompt {
  text: string;
  /** The ID and the version of each template that the prompt used, for example "contract/code@3f9a01b2c4d5". */
  templates: string[];
}

export interface PromptSources {
  /** The run file, the shared parts, and the contracts. Keep them in the files of the factory: they change with the code. */
  factory: PromptSource;
  /** The role files. A later source, for example LangSmith, can give only these. */
  roles: PromptSource;
}

/**
 * Loads the prompt templates once, makes sure that they use only the variables of the catalog,
 * and makes the prompt of each run.
 */
export class PromptService {
  private constructor(private readonly templates: Map<string, PromptTemplate>) {}

  static async create(sources?: PromptSources): Promise<PromptService> {
    const files = new FilePromptSource();
    const { factory, roles } = sources ?? { factory: files, roles: files };
    const loaded = await Promise.all([...FACTORY_IDS.map((id) => factory.get(id)), ...ROLE_IDS.map((id) => roles.get(id))]);
    const map = new Map<string, PromptTemplate>();
    for (const t of loaded) {
      checkTemplate(t);
      map.set(t.id, t);
    }
    return new PromptService(map);
  }

  render(c: PromptContext): RenderedPrompt {
    const vars = toVars(c);
    const used: PromptTemplate[] = [this.get('run'), ...PARTIALS.map((p) => this.get(p === 'contract' ? CONTRACT_OF[c.role] : p))];
    let roleText = c.instructions?.trim() ?? '';
    if (!roleText) {
      const role = this.get(`role/${c.role}`);
      used.push(role);
      roleText = Mustache.render(role.text, vars, {}, RENDER_OPTIONS).trim();
    }
    const partials: Record<string, string> = {};
    for (const p of PARTIALS) partials[p] = this.get(p === 'contract' ? CONTRACT_OF[c.role] : p).text;
    const text = Mustache.render(this.get('run').text, PromptVars.parse({ ...vars, roleText }), partials, RENDER_OPTIONS);
    return { text: tidy(text), templates: used.map((t) => `${t.id}@${t.version}`) };
  }

  private get(id: string): PromptTemplate {
    const t = this.templates.get(id);
    if (!t) throw new PromptError(`The prompt "${id}" is not loaded.`);
    return t;
  }
}

/** Removes the empty lines that a hidden section leaves: not more than one empty line in a row, no empty line at the start or the end. */
function tidy(text: string): string {
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

type Token = [type: string, value: string, start: number, end: number, children?: Token[]];

/**
 * Makes sure that a template uses only the variables of the catalog.
 * A wrong name gives an error when the factory starts, not an empty place in a prompt.
 */
export function checkTemplate(t: PromptTemplate): void {
  const known = new Set(Object.keys(PromptVars.shape));
  const fail = (msg: string): never => {
    throw new PromptError(`The prompt "${t.id}": ${msg}`);
  };
  let tokens: Token[];
  try {
    tokens = Mustache.parse(t.text) as unknown as Token[];
  } catch (err) {
    return fail(`the Mustache text is not correct: ${(err as Error).message}`);
  }
  const walk = (list: Token[], item: string[]): void => {
    for (const [type, name, , , children] of list) {
      if (type === 'text' || type === '!') continue;
      if (type === '=') fail('do not change the tag delimiters.');
      if (type === '>') {
        if (t.id !== 'run') fail(`only "run" can use a partial, but it uses "${name}".`);
        if (!(PARTIALS as readonly string[]).includes(name)) fail(`the partial "${name}" is not known. Use one of: ${PARTIALS.join(', ')}.`);
        continue;
      }
      if (name.includes('.')) fail(`use a name with no dot, not "${name}".`);
      if (item.includes(name)) {
        if (children) walk(children, item);
        continue;
      }
      if (!known.has(name)) fail(`the variable "${name}" is not in the catalog (apps/factory/src/prompts/vars.ts).`);
      if (RUN_ONLY.includes(name as VarName) && t.id !== 'run') fail(`only "run" can use "${name}".`);
      if (children) walk(children, type === '#' ? (LIST_ITEM_VARS[name as VarName] ?? item) : item);
    }
  };
  walk(tokens, []);
}
