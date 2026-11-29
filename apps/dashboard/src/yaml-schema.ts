import { isMap, isScalar, parseDocument, type Document, type Node } from 'yaml';

export type Schema = Record<string, unknown>;
export type PathStep = string | number;

export interface Diagnostic {
  from: number;
  to: number;
  message: string;
}

export interface KeyOption {
  label: string;
  apply: string;
  info?: string;
}

export interface ValueOption {
  label: string;
}

export interface Completion<T> {
  from: number;
  options: T[];
}

export interface Hover {
  from: number;
  to: number;
  text: string;
}

export interface ErrorLike {
  keyword: string;
  instancePath: string;
  schemaPath: string;
  message?: string;
  params: Record<string, unknown>;
}

export interface Validator {
  (data: unknown): boolean;
  errors?: ErrorLike[] | null;
  schema?: unknown;
}

const asMap = (v: unknown): Schema | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Schema) : undefined;
const asList = (v: unknown): Schema[] =>
  Array.isArray(v) ? v.map(asMap).filter((x): x is Schema => x !== undefined) : [];

function resolve(root: Schema, schema: Schema): Schema {
  const ref = schema.$ref;
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return schema;
  let node: unknown = root;
  for (const part of ref.slice(2).split('/')) node = asMap(node)?.[part];
  return asMap(node) ?? schema;
}

function branches(root: Schema, schema: Schema, depth = 0): Schema[] {
  const own = resolve(root, schema);
  if (depth > 8) return [own];
  const inner = [...asList(own.anyOf), ...asList(own.oneOf), ...asList(own.allOf)];
  return inner.length === 0 ? [own] : [own, ...inner.flatMap((s) => branches(root, s, depth + 1))];
}

function step(root: Schema, schema: Schema, key: PathStep): Schema | undefined {
  const found: Schema[] = [];
  for (const branch of branches(root, schema)) {
    if (typeof key === 'number') {
      const items = asMap(branch.items);
      if (items) found.push(items);
      continue;
    }
    const direct = asMap(asMap(branch.properties)?.[key]);
    if (direct) {
      found.push(direct);
      continue;
    }
    const pattern = Object.entries(asMap(branch.patternProperties) ?? {}).find(([p]) => new RegExp(p).test(key));
    const extra = asMap(pattern?.[1]) ?? asMap(branch.additionalProperties);
    if (extra) found.push(extra);
  }
  if (found.length === 0) return undefined;
  return found.length === 1 ? found[0] : { anyOf: found };
}

export function subSchema(schema: Schema, path: PathStep[]): Schema | undefined {
  let current: Schema | undefined = schema;
  for (const key of path) {
    if (!current) return undefined;
    current = step(schema, current, key);
  }
  return current;
}

function objectProperties(root: Schema, schema: Schema): Schema {
  const merged: Schema = {};
  for (const branch of branches(root, schema)) {
    for (const [key, value] of Object.entries(asMap(branch.properties) ?? {})) merged[key] ??= value;
  }
  return merged;
}

const KEY_LINE = /^("[^"]*"|'[^']*'|[^\s#:'"-][^:#]*?|-[^\s:#][^:#]*?)\s*:(?:\s|$)/;

interface Line {
  index: number;
  start: number;
  text: string;
  dash: number | null;
  content: number;
  key: string | null;
}

const unquote = (key: string) => key.replace(/^(["'])(.*)\1$/, '$2');

function parseLines(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  text.split('\n').forEach((raw, index) => {
    const lead = /^(\s*)((?:-\s+)*)/.exec(raw);
    const content = lead?.[0].length ?? 0;
    const rest = raw.slice(content);
    const key = KEY_LINE.exec(rest)?.[1];
    lines.push({
      index,
      start,
      text: raw,
      dash: lead?.[2] ? (lead[1]?.length ?? 0) : null,
      content,
      key: key === undefined ? null : unquote(key),
    });
    start += raw.length + 1;
  });
  return lines;
}

const isBlank = (line: Line) => line.text.trim() === '' || line.text.trim().startsWith('#');

interface Frame {
  indent: number;
  step: PathStep;
  list: boolean;
}

function pushLine(stack: Frame[], line: Line) {
  const top = () => stack.at(-1);
  if (line.dash !== null) {
    const dash = line.dash;
    while (top() && ((top()?.indent ?? 0) > dash || (top()?.indent === dash && top()?.list))) stack.pop();
    stack.push({ indent: dash, step: 0, list: true });
  } else {
    while (top() && (top()?.indent ?? 0) >= line.content) stack.pop();
  }
  if (line.key !== null) {
    while (top() && (top()?.indent ?? 0) >= line.content && !top()?.list) stack.pop();
    stack.push({ indent: line.content, step: line.key, list: false });
  }
}

interface Context {
  path: PathStep[];
  line: Line;
  lines: Line[];
  contentColumn: number;
}

const FLOW_STEP: Record<string, number> = { '{': 1, '[': 1, '}': -1, ']': -1 };
const insideFlow = (prefix: string) => [...prefix].reduce((n, c) => n + (FLOW_STEP[c] ?? 0), 0) > 0;

function contextAt(text: string, offset: number): Context | null {
  const lines = parseLines(text);
  const line = lines.find((l) => offset >= l.start && offset <= l.start + l.text.length);
  if (!line) return null;
  const prefix = line.text.slice(0, offset - line.start);
  if (insideFlow(prefix)) return null;
  const stack: Frame[] = [];
  for (const above of lines.slice(0, line.index)) if (!isBlank(above)) pushLine(stack, above);
  const bare = /^(\s*)((?:-\s+)*)$/.test(line.text);
  const lead = /^\s*(?:-\s+)*/.exec(prefix)?.[0] ?? '';
  const column = bare ? lead.length : line.content;
  pushLine(stack, { ...line, content: column, key: null });
  return { path: stack.map((f) => f.step), line, lines, contentColumn: column };
}

export function pathAt(text: string, offset: number): PathStep[] | null {
  return contextAt(text, offset)?.path ?? null;
}

function siblingKeys(ctx: Context): Set<string> {
  const keys = new Set<string>();
  const column = ctx.contentColumn;
  for (let i = ctx.line.index - 1; i >= 0; i--) {
    const line = ctx.lines[i];
    if (!line || isBlank(line)) continue;
    if (line.content < column) break;
    if (line.content === column && line.key !== null) keys.add(line.key);
    if (line.dash !== null && line.content <= column) break;
  }
  for (let i = ctx.line.index + 1; i < ctx.lines.length; i++) {
    const line = ctx.lines[i];
    if (!line || isBlank(line)) continue;
    if (line.content < column) break;
    if (line.dash !== null && line.content <= column) break;
    if (line.content === column && line.key !== null) keys.add(line.key);
  }
  const own = ctx.line.key;
  if (own) keys.delete(own);
  return keys;
}

const KEY_WORD = /^(\s*(?:-\s+)*)([\w.$@/-]*)$/;

export function keyCompletions(schema: Schema, text: string, offset: number): Completion<KeyOption> | null {
  const ctx = contextAt(text, offset);
  if (!ctx) return null;
  const prefix = ctx.line.text.slice(0, offset - ctx.line.start);
  const match = KEY_WORD.exec(prefix);
  if (!match) return null;
  const here = subSchema(schema, ctx.path);
  if (!here) return null;
  const present = siblingKeys(ctx);
  const options = Object.entries(objectProperties(schema, here))
    .filter(([key]) => !present.has(key))
    .map(([key, value]) => {
      const description = asMap(value)?.description;
      return {
        label: key,
        apply: `${key}: `,
        ...(typeof description === 'string' ? { info: description } : {}),
      };
    });
  if (options.length === 0) return null;
  return { from: offset - (match[2]?.length ?? 0), options };
}

function permittedValues(root: Schema, schema: Schema): string[] {
  const values: string[] = [];
  for (const branch of branches(root, schema)) {
    if (Array.isArray(branch.enum)) values.push(...branch.enum.map(String));
    else if (branch.type === 'boolean') values.push('true', 'false');
    else if ('const' in branch) values.push(String(branch.const));
  }
  return [...new Set(values)];
}

const VALUE_LINE = /^(\s*(?:-\s+)*)("[^"]*"|'[^']*'|[^\s#:'"-][^:#]*?|-[^\s:#][^:#]*?)\s*:\s+([\w.-]*)$/;

export function valueCompletions(schema: Schema, text: string, offset: number): Completion<ValueOption> | null {
  const ctx = contextAt(text, offset);
  if (!ctx) return null;
  const prefix = ctx.line.text.slice(0, offset - ctx.line.start);
  const match = VALUE_LINE.exec(prefix);
  if (!match) return null;
  const here = subSchema(schema, [...ctx.path, unquote(match[2] ?? '')]);
  if (!here) return null;
  const values = permittedValues(schema, here);
  if (values.length === 0) return null;
  return { from: offset - (match[3]?.length ?? 0), options: values.map((label) => ({ label })) };
}

export function hoverText(schema: Schema, text: string, offset: number): Hover | null {
  const ctx = contextAt(text, offset);
  if (!ctx || ctx.line.key === null) return null;
  const rest = ctx.line.text.slice(ctx.line.content);
  const raw = KEY_LINE.exec(rest)?.[1];
  if (raw === undefined) return null;
  const from = ctx.line.start + ctx.line.content;
  const to = from + raw.length;
  if (offset < from || offset > to) return null;
  const found = subSchema(schema, [...ctx.path, ctx.line.key]);
  if (!found) return null;
  const parts: string[] = [];
  const description = branches(schema, found).find((b) => typeof b.description === 'string')?.description;
  if (typeof description === 'string') parts.push(description);
  const values = permittedValues(schema, found).filter(() =>
    branches(schema, found).some((b) => Array.isArray(b.enum)),
  );
  if (values.length > 0) parts.push(`Values: ${values.join(', ')}`);
  return parts.length === 0 ? null : { from, to, text: parts.join('\n') };
}

function pointer(root: unknown, path: string): Schema | undefined {
  let node: unknown = root;
  for (const part of path.replace(/^#\/?/, '').split('/').filter(Boolean)) {
    node = asMap(node)?.[decodeURIComponent(part)] ?? (Array.isArray(node) ? node[Number(part)] : undefined);
  }
  return asMap(node);
}

const pathSteps = (instancePath: string) =>
  instancePath
    .split('/')
    .slice(1)
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));

function nodeRange(doc: Document.Parsed, path: string[], text: string): { from: number; to: number } {
  for (let length = path.length; length >= 0; length--) {
    const node = doc.getIn(path.slice(0, length), true) as Node | undefined;
    let range = node?.range;
    if (length > 0 && (!range || range[0] === range[1])) {
      const parent = doc.getIn(path.slice(0, length - 1), true);
      const pair = isMap(parent)
        ? parent.items.find((p) => String((p.key as Node | null)?.toJS?.(doc) ?? '') === path[length - 1])
        : undefined;
      const keyRange = (pair?.key as Node | undefined)?.range;
      if (keyRange) range = keyRange;
    }
    if (!range) continue;
    const from = range[0];
    let to = range[1];
    if (node && !isScalar(node))
      to = Math.min(to, text.indexOf('\n', from) < 0 ? text.length : text.indexOf('\n', from));
    return { from, to: Math.max(to, from) };
  }
  return { from: 0, to: 0 };
}

function keyRange(doc: Document.Parsed, path: string[], name: string, text: string) {
  const map = doc.getIn(path, true);
  if (isMap(map)) {
    const pair = map.items.find((p) => String((p.key as Node | null)?.toJS?.(doc) ?? '') === name);
    const range = (pair?.key as Node | undefined)?.range;
    if (range) return { from: range[0], to: range[1] };
  }
  return nodeRange(doc, path, text);
}

function message(error: ErrorLike, validate: Validator): string {
  const params = error.params;
  switch (error.keyword) {
    case 'additionalProperties':
      return `unknown key \`${String(params.additionalProperty)}\``;
    case 'required':
      return `add the key \`${String(params.missingProperty)}\``;
    case 'enum':
      return `use one of: ${(params.allowedValues as unknown[]).join(', ')}`;
    case 'type':
      return `use a ${Array.isArray(params.type) ? params.type.join(' or ') : String(params.type)}`;
    case 'pattern': {
      const parent = pointer(validate.schema, error.schemaPath.replace(/\/pattern$/, ''));
      return typeof parent?.description === 'string' ? parent.description : 'the value has a wrong form';
    }
    default:
      return error.message ?? 'the value is not valid';
  }
}

export function schemaDiagnostics(validate: Validator, text: string): Diagnostic[] {
  const doc = parseDocument(text);
  const syntax = doc.errors[0];
  if (syntax) return [{ from: syntax.pos[0], to: Math.max(syntax.pos[1], syntax.pos[0]), message: syntax.message }];
  if (validate(doc.toJS())) return [];
  const all = validate.errors ?? [];
  const unions = all.filter((e) => e.keyword === 'anyOf' || e.keyword === 'oneOf');
  const errors = all.filter(
    (e) =>
      !unions.some(
        (u) => u !== e && e.schemaPath.startsWith(`${u.schemaPath}/`) && e.instancePath.startsWith(u.instancePath),
      ),
  );
  const byRange = new Map<string, Diagnostic>();
  for (const error of errors) {
    const steps = pathSteps(error.instancePath);
    const range =
      error.keyword === 'additionalProperties'
        ? keyRange(doc, steps, String(error.params.additionalProperty), text)
        : nodeRange(doc, steps, text);
    const id = `${range.from}:${range.to}`;
    const text1 =
      error.keyword === 'anyOf' || error.keyword === 'oneOf'
        ? 'the value is not one of the permitted forms'
        : message(error, validate);
    const known = byRange.get(id);
    if (!known) byRange.set(id, { ...range, message: text1 });
    else if (!known.message.split('\n').includes(text1)) known.message += `\n${text1}`;
  }
  return [...byRange.values()].sort((a, b) => a.from - b.from);
}
