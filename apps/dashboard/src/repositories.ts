import type {
  OnboardingPhase,
  OnboardingReport,
  RepoCheck,
  RepositoryImportRowDto,
  RepositoryImportState,
} from '@ai-factory/shared';
import { createTwoFilesPatch } from 'diff';
import { parse, parseDocument, stringify } from 'yaml';

export type Item = Record<string, unknown>;

export interface FactoryFacts {
  apps: string[];
  write: boolean;
  environments: string[];
  defaults: Item;
  items: Item[];
}

const isMap = (v: unknown): v is Item => typeof v === 'object' && v !== null && !Array.isArray(v);
const mapOf = (v: unknown): Item => (isMap(v) ? v : {});

function parseMap(text: string): Item {
  try {
    return mapOf(parse(text));
  } catch {
    return {};
  }
}

export function factoryFacts(text: string): FactoryFacts {
  const file = parseMap(text);
  const github = mapOf(file.github);
  const repositories = Array.isArray(file.repositories) ? file.repositories.filter(isMap) : [];
  return {
    apps: Object.keys(mapOf(github.apps)),
    write: github.write === true,
    environments: Object.keys(mapOf(file.environments)),
    defaults: mapOf(mapOf(file.defaults).repository),
    items: repositories,
  };
}

export interface ItemForm {
  label: string;
  runsOn: string[];
  agent: string;
  environment: string;
  authors: string;
  viewers: string[];
  approvers: string[];
}

export const emptyForm = (): ItemForm => ({
  label: '',
  runsOn: [],
  agent: '',
  environment: '',
  authors: '',
  viewers: [],
  approvers: [],
});

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const asStrings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const asString = (v: unknown): string => (typeof v === 'string' ? v : '');

export function buildItem(form: ItemForm, defaults: Item, base: Item = {}): Item {
  const item: Item = { ...base };
  const set = (key: string, value: unknown, empty: boolean) => {
    if (empty || sameValue(value, defaults[key])) delete item[key];
    else item[key] = value;
  };
  set('label', form.label.trim(), form.label.trim() === '');
  set('runsOn', form.runsOn, form.runsOn.length === 0);
  set('agent', form.agent, form.agent === '');
  const environment = isMap(base.environment) ? { ...base.environment, name: form.environment } : form.environment;
  set('environment', environment, form.environment === '');
  set('authors', form.authors, form.authors === '');
  const access: Item = { ...mapOf(base.access) };
  if (form.viewers.length > 0) access.viewers = form.viewers;
  else delete access.viewers;
  if (form.approvers.length > 0) access.approvers = form.approvers;
  else delete access.approvers;
  if (Object.keys(access).length > 0) item.access = access;
  else delete item.access;
  return item;
}

export function formFromItem(item: Item): ItemForm {
  const access = mapOf(item.access);
  return {
    label: asString(item.label),
    runsOn: asStrings(item.runsOn),
    agent: asString(item.agent),
    environment: isMap(item.environment) ? asString(item.environment.name) : asString(item.environment),
    authors: asString(item.authors),
    viewers: asStrings(access.viewers),
    approvers: asStrings(access.approvers),
  };
}

export interface Access {
  app?: string;
  tokenEnv?: string;
}

function credentialOf(access: Access): Item {
  if (access.app) return { app: access.app };
  if (access.tokenEnv) return { tokenEnv: access.tokenEnv };
  return {};
}

export type AccessMode = 'app' | 'token';

export function initialAccess(item: Item, apps: string[]): { mode: AccessMode; access: Access } {
  if (typeof item.tokenEnv === 'string') return { mode: 'token', access: { tokenEnv: item.tokenEnv } };
  if (typeof item.app === 'string') return { mode: 'app', access: { app: item.app } };
  const [first] = apps;
  return first ? { mode: 'app', access: { app: first } } : { mode: 'token', access: { tokenEnv: '' } };
}

export function itemsFor(repos: string[], access: Access, fields: Item): Item[] {
  const credential: Item = credentialOf(access);
  const { repo: _repo, app: _app, tokenEnv: _tokenEnv, ...rest } = fields;
  return repos.map((repo) => ({ repo, ...credential, ...rest }));
}

export const itemToYaml = (item: Item): string => (Object.keys(item).length === 0 ? '' : stringify(item));

export type YamlItem = { ok: true; item: Item } | { ok: false; error: string };

export function yamlToItem(text: string): YamlItem {
  if (text.trim() === '') return { ok: true, item: {} };
  let value: unknown;
  try {
    value = parse(text);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? (e.message.split('\n')[0] ?? 'Wrong YAML.') : 'Wrong YAML.' };
  }
  if (!isMap(value)) return { ok: false, error: 'The text must be a YAML map.' };
  return { ok: true, item: value };
}

export type ImportAction = 'add' | 'replace' | 'skip';

export interface ImportChoice {
  action: ImportAction;
  allowed: ImportAction[];
  editable: boolean;
}

const ALLOWED: Record<RepositoryImportState, ImportAction[]> = {
  new: ['add', 'skip'],
  changed: ['replace', 'skip'],
  identical: ['skip'],
  error: ['skip'],
};

export function importActions(rows: Pick<RepositoryImportRowDto, 'repo' | 'state'>[]): Record<string, ImportChoice> {
  return Object.fromEntries(
    rows.map((r) => {
      const allowed = ALLOWED[r.state];
      return [r.repo, { action: allowed[0] ?? 'skip', allowed, editable: allowed.length > 1 }];
    }),
  );
}

export interface ImportPlan {
  add: Item[];
  replace: Item[];
}

export function importPlan(text: string, actions: Record<string, ImportAction>): ImportPlan {
  let list: unknown;
  try {
    const map = mapOf(parse(text));
    list = 'repositories' in map ? map.repositories : [map];
  } catch {
    list = [];
  }
  const items = Array.isArray(list) ? list.filter(isMap) : [];
  const pick = (action: ImportAction) => items.filter((i) => typeof i.repo === 'string' && actions[i.repo] === action);
  return { add: pick('add'), replace: pick('replace') };
}

export interface BootstrapState {
  shown: boolean;
  enabled: boolean;
  reason: string | null;
}

export const WRITE_OFF_REASON = 'github.write is false';

const ONBOARDING_PHASE: Record<OnboardingPhase, string> = {
  agent: 'the agent works',
  commit: 'the factory commits the files',
  smoke: 'the smoke run',
  pr: 'the factory opens the PR',
};

export const onboardingProgress = (r: OnboardingReport): string =>
  `Onboarding: round ${r.round} of ${r.maxRounds}, ${ONBOARDING_PHASE[r.phase]}.`;

export const onboardingShown = (checks: RepoCheck[], onboarding: OnboardingReport | null | undefined): boolean =>
  !!onboarding &&
  (onboarding.state === 'running' || !checks.some((c) => c.id === 'config_folder' && c.status === 'ok'));

export function bootstrapState(
  checks: RepoCheck[],
  write: boolean,
  onboarding: OnboardingReport | null = null,
): BootstrapState {
  const running = onboarding?.state === 'running';
  const shown = running || checks.some((c) => c.id === 'config_folder' && c.status === 'note');
  let reason: string | null = null;
  if (shown && !write) reason = WRITE_OFF_REASON;
  if (running) reason = onboardingProgress(onboarding);
  return { shown, enabled: shown && reason === null, reason };
}

export const labelShown = (checks: RepoCheck[]): boolean => checks.some((c) => c.id === 'label_exists');

export const runnerLabels = (runners: { labels: string[] }[]): string[] => [
  ...new Set(runners.flatMap((r) => r.labels)),
];

export function appendItems(text: string, items: Item[]): string {
  const doc = parseDocument(text);
  for (const item of items) doc.addIn(['repositories'], item);
  return String(doc);
}

export const combinedPatch = (before: string, after: string): string =>
  createTwoFilesPatch('factory.yaml', 'factory.yaml', before, after, 'current', 'new');

export interface EnvironmentButton {
  shown: boolean;
  disabled: boolean;
  label: string;
}

export function environmentButton(report: { state: string } | null, admin: boolean): EnvironmentButton {
  const running = report?.state === 'running';
  return { shown: admin, disabled: running, label: running ? 'Checking environment…' : 'Check environment' };
}
