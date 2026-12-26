import type { AgentRole } from '../agent/types';
import Mustache from 'mustache';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { FilePromptSource, fileOf, PromptError, type PromptFile, type PromptSource } from './source';
import { errorMessage } from '../util';
import { LIST_ITEM_VARS, type PromptContext, PromptVars, toVars, type VarName } from './vars';

const FACTORY_IDS = [
  'common',
  'inputs',
  'with',
  'notes',
  'contract/spec',
  'contract/code',
  'contract/check',
  'contract/triage',
  'contract/plan',
  'contract/onboarding',
] as const;
const ROLE_IDS = [
  'role/spec',
  'role/code',
  'role/review',
  'role/qa',
  'role/triage',
  'role/plan',
  'role/onboarding',
] as const;

const CONTRACT_OF: Record<AgentRole, string> = {
  onboarding: 'contract/onboarding',
  spec: 'contract/spec',
  code: 'contract/code',
  review: 'contract/check',
  qa: 'contract/check',
  triage: 'contract/triage',
  plan: 'contract/plan',
};

const WRITES_NOTES: ReadonlySet<AgentRole> = new Set(['spec', 'code', 'plan']);

const RENDER_OPTIONS = { escape: (s: string) => s };

const RoleTexts = z.strictObject({
  default: z.string().min(1),
  spec: z.string().min(1).optional(),
  code: z.string().min(1).optional(),
  review: z.string().min(1).optional(),
  qa: z.string().min(1).optional(),
  triage: z.string().min(1).optional(),
  plan: z.string().min(1).optional(),
  onboarding: z.string().min(1).optional(),
});

const InputsFile = z.strictObject({
  files: z.record(z.string().regex(/^[a-z][a-z0-9.-]*\/?$/), z.union([z.string().min(1), RoleTexts])),
  secrets: z.string().min(1),
  mcp: z.string().min(1),
});
type InputsFile = z.infer<typeof InputsFile>;

interface RenderedPrompt {
  text: string;
  templates: string[];
}

interface PromptSources {
  factory: PromptSource;
  roles: PromptSource;
}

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
    const inputsFile = loaded.find((f) => f.id === 'inputs');
    if (!inputsFile) throw new PromptError(`The prompt file ${fileOf('inputs')} is missing.`);
    const templates = new Map(loaded.filter((f) => f.id !== 'inputs').map((f) => [f.id, parseTemplate(f)]));
    return new PromptService(templates, parseInputs(inputsFile));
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
    if (c.mcp?.length) lines.push(`- ${say(this.inputs.mcp)}`);
    return `Input:\n${lines.join('\n')}`;
  }
}

function parseInputs(f: PromptFile): InputsFile & { file: PromptFile } {
  let data: unknown;
  try {
    data = parseYaml(f.text);
  } catch (err) {
    throw new PromptError(`${fileOf(f.id)} is not correct YAML: ${errorMessage(err)}`);
  }
  const r = InputsFile.safeParse(data);
  if (!r.success) throw new PromptError(`${fileOf(f.id)} is not correct: ${z.prettifyError(r.error)}`);
  for (const [name, text] of Object.entries(r.data.files)) {
    for (const t of typeof text === 'string' ? [text] : Object.values(text)) checkTemplate(`inputs: ${name}`, t ?? '');
  }
  checkTemplate('inputs: secrets', r.data.secrets);
  checkTemplate('inputs: mcp', r.data.mcp);
  return { ...r.data, file: f };
}

interface Template {
  file: PromptFile;
  description: string;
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
    head = parseYaml(m[1] ?? '');
  } catch (err) {
    throw new PromptError(`The prompt "${f.id}": the front matter is not correct YAML: ${errorMessage(err)}`);
  }
  const r = FrontMatter.safeParse(head);
  if (!r.success)
    throw new PromptError(`The prompt "${f.id}": the front matter is not correct: ${z.prettifyError(r.error)}`);
  const body = m[2] ?? '';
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

export function checkTemplate(id: string, text: string): string[] {
  const fail = (msg: string): never => {
    throw new PromptError(`The prompt "${id}": ${msg}`);
  };
  let tokens: Token[];
  try {
    tokens = Mustache.parse(text) as unknown as Token[];
  } catch (err) {
    return fail(`the Mustache text is not correct: ${errorMessage(err)}`);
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
