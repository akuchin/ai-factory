import type { StepRole } from '@ai-factory/shared';
import Mustache from 'mustache';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { FilePromptSource, fileOf, PromptError, type PromptFile, type PromptSource } from './source';
import { LIST_ITEM_VARS, type PromptContext, PromptVars, toVars, type VarName } from './vars';

/**
 * The texts of the factory. The contracts tell the files, the result format, and the rules. A project cannot change
 * them.
 */
const FACTORY_IDS = ['common', 'inputs', 'with', 'notes', 'contract/spec', 'contract/code', 'contract/check'] as const;
/** The role files. `instructions` of a project replaces the role file of its step. */
const ROLE_IDS = ['role/spec', 'role/code', 'role/review', 'role/qa'] as const;

const CONTRACT_OF: Record<StepRole, string> = {
  spec: 'contract/spec',
  code: 'contract/code',
  review: 'contract/check',
  qa: 'contract/check',
};

/** The roles that keep notes for the next run. */
const WRITES_NOTES: ReadonlySet<StepRole> = new Set(['spec', 'code']);

/** No HTML escape: a prompt is plain text, and "/" or '"' must stay as they are. */
const RENDER_OPTIONS = { escape: (s: string) => s };

const RoleTexts = z.strictObject({
  default: z.string().min(1),
  spec: z.string().min(1).optional(),
  code: z.string().min(1).optional(),
  review: z.string().min(1).optional(),
  qa: z.string().min(1).optional(),
});

/** prompts/inputs.yaml: the text of each file in /work/in, and the line of the project secrets. */
const InputsFile = z.strictObject({
  files: z.record(z.string().regex(/^[a-z][a-z0-9.-]*$/), z.union([z.string().min(1), RoleTexts])),
  secrets: z.string().min(1),
});
type InputsFile = z.infer<typeof InputsFile>;

export interface RenderedPrompt {
  text: string;
  /** The ID and the version of each file that the prompt used, for example "contract/code@3f9a01b2c4d5". */
  templates: string[];
}

export interface PromptSources {
  /**
   * The shared parts, the input texts, and the contracts. Keep them in the files of the factory: they change with the
   * code.
   */
  factory: PromptSource;
  /** The role files. A later source, for example LangSmith, can give only these. */
  roles: PromptSource;
}

/**
 * Loads the prompt files once, makes sure that they obey the template rules, and makes the prompt of each run.
 * The order of the parts is here, in the code. The files contain only the text.
 */
export class PromptService {
  private constructor(
    private readonly templates: Map<string, Template>,
    private readonly inputs: InputsFile & { file: PromptFile },
  ) {}

  static async create(sources?: PromptSources): Promise<PromptService> {
    const local = new FilePromptSource();
    const { factory, roles } = sources ?? { factory: local, roles: local };
    const loaded = await Promise.all([
      ...FACTORY_IDS.map((id) => factory.get(id)),
      ...ROLE_IDS.map((id) => roles.get(id)),
    ]);
    const templates = new Map(loaded.filter((f) => f.id !== 'inputs').map((f) => [f.id, parseTemplate(f)]));
    return new PromptService(templates, parseInputs(loaded.find((f) => f.id === 'inputs')!));
  }

  render(c: PromptContext): RenderedPrompt {
    const vars = toVars(c);
    const used = new Set<PromptFile>();
    const part = (id: string): string => {
      const t = this.templates.get(id);
      if (!t) throw new PromptError(`The prompt "${id}" is not loaded.`);
      used.add(t.file);
      return Mustache.render(t.body, vars, {}, RENDER_OPTIONS).trim();
    };
    const extra = c.extraInstructions?.trim();
    const parts = [
      part('common'),
      c.instructions?.trim() || part(`role/${c.role}`),
      this.inputList(c, vars, used),
      vars.hasWith ? part('with') : '',
      part(CONTRACT_OF[c.role]),
      WRITES_NOTES.has(c.role) ? part('notes') : '',
      extra ? `Project rules:\n${extra}` : '',
    ];
    return { text: parts.filter(Boolean).join('\n\n'), templates: [...used].map((f) => `${f.id}@${f.version}`) };
  }

  /** The list of the files in /work/in, in the order of inputs.yaml. */
  private inputList(c: PromptContext, vars: PromptVars, used: Set<PromptFile>): string {
    used.add(this.inputs.file);
    const unknown = c.inputs.filter((name) => !(name in this.inputs.files));
    if (unknown.length)
      throw new PromptError(`prompts/inputs.yaml has no text for these files in /work/in: ${unknown.join(', ')}.`);
    const say = (text: string) => Mustache.render(text, vars, {}, RENDER_OPTIONS).trim();
    const lines: string[] = [];
    for (const [name, text] of Object.entries(this.inputs.files)) {
      if (!c.inputs.includes(name)) continue;
      lines.push(`- /work/in/${name}: ${say(typeof text === 'string' ? text : (text[c.role] ?? text.default))}`);
    }
    if (c.secrets?.length) lines.push(`- ${say(this.inputs.secrets)}`);
    return `Input:\n${lines.join('\n')}`;
  }
}

function parseInputs(f: PromptFile): InputsFile & { file: PromptFile } {
  let data: unknown;
  try {
    data = parseYaml(f.text);
  } catch (err) {
    throw new PromptError(`${fileOf(f.id)} is not correct YAML: ${(err as Error).message}`);
  }
  const r = InputsFile.safeParse(data);
  if (!r.success) throw new PromptError(`${fileOf(f.id)} is not correct: ${z.prettifyError(r.error)}`);
  for (const [name, text] of Object.entries(r.data.files)) {
    for (const t of typeof text === 'string' ? [text] : Object.values(text)) checkTemplate(`inputs: ${name}`, t ?? '');
  }
  checkTemplate('inputs: secrets', r.data.secrets);
  return { ...r.data, file: f };
}

/** A template file: a YAML front matter between two "---" lines, then the Mustache text. */
interface Template {
  file: PromptFile;
  description: string;
  /** The variables that the text uses. The front matter lists them, so a person sees them at the top of the file. */
  vars: string[];
  body: string;
}

const FrontMatter = z.strictObject({
  description: z.string().min(1),
  vars: z.array(z.string()),
});

export function parseTemplate(f: PromptFile): Template {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(f.text);
  if (!m)
    throw new PromptError(`The prompt "${f.id}": start the file with a front matter: "---", description, vars, "---".`);
  let head: unknown;
  try {
    head = parseYaml(m[1]!);
  } catch (err) {
    throw new PromptError(`The prompt "${f.id}": the front matter is not correct YAML: ${(err as Error).message}`);
  }
  const r = FrontMatter.safeParse(head);
  if (!r.success)
    throw new PromptError(`The prompt "${f.id}": the front matter is not correct: ${z.prettifyError(r.error)}`);
  const body = m[2]!;
  const used = checkTemplate(f.id, body);
  const missing = used.filter((n) => !r.data.vars.includes(n));
  const extra = r.data.vars.filter((n) => !used.includes(n));
  if (missing.length)
    throw new PromptError(
      `The prompt "${f.id}": add these names to "vars" in the front matter: ${missing.join(', ')}.`,
    );
  if (extra.length)
    throw new PromptError(`The prompt "${f.id}": the text does not use these names of "vars": ${extra.join(', ')}.`);
  return { file: f, description: r.data.description, vars: r.data.vars, body };
}

type Token = [type: string, value: string, start: number, end: number, children?: Token[]];

/**
 * Makes sure that a template is flat text: it inserts values from the catalog and shows or hides lines.
 * - A section is a flag or a list. A section in a section is not permitted.
 * - No inverted section ({{^x}}), no partial ({{> x}}), and no change of the tag delimiters.
 * A wrong template stops the start of the factory, so a prompt never gets an empty place.
 * Gives the names of the catalog that the text uses. The fields of a list item are not in the result.
 */
export function checkTemplate(id: string, text: string): string[] {
  const fail = (msg: string): never => {
    throw new PromptError(`The prompt "${id}": ${msg}`);
  };
  let tokens: Token[];
  try {
    tokens = Mustache.parse(text) as unknown as Token[];
  } catch (err) {
    return fail(`the Mustache text is not correct: ${(err as Error).message}`);
  }
  const known = new Set(Object.keys(PromptVars.shape));
  const used: string[] = [];
  const walk = (list: Token[], item: string[] | null): void => {
    for (const [type, name, , , children] of list) {
      if (type === 'text' || type === '!') continue;
      if (type === '=') fail('do not change the tag delimiters.');
      if (type === '>') fail(`do not use a partial ({{> ${name}}}). The service puts the parts in order.`);
      if (type === '^') fail(`do not use an inverted section ({{^${name}}}). Add a flag to the catalog.`);
      if (name.includes('.')) fail(`use a name with no dot, not "${name}".`);
      if (item?.includes(name)) continue;
      if (!known.has(name)) fail(`the variable "${name}" is not in the catalog (apps/factory/src/prompts/vars.ts).`);
      if (!used.includes(name)) used.push(name);
      if (type === '#') {
        if (item !== null) fail(`do not put the section "${name}" in a section.`);
        walk(children ?? [], LIST_ITEM_VARS[name as VarName] ?? []);
      }
    }
  };
  walk(tokens, null);
  return used;
}
