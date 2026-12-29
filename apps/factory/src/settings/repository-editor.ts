import type {
  CandidateCheckDto,
  InstallationListDto,
  LabelResultDto,
  RepositoryExportDto,
  RepositoryImportDto,
  RepositoryPreviewDto,
} from '@ai-factory/shared';
import { agentNamesOf, type Config, parseConfigText, type RepoConfig } from '../config';
import type { ConfigHolder } from '../config-holder';
import type { Store } from '../db/store';
import type { CodeHost } from '../code-host/code-host';
import { checkRepository } from '../repo-diagnosis';
import { runnerMatches } from '../runner/labels';
import type { Tracker } from '../tracker/tracker';
import { errorMessage, httpStatus } from '../util';
import {
  editRepositories,
  exportResolved,
  exportWritten,
  importRows,
  lineDiff,
  type RepositoryOp,
  repositoryItems,
} from './repositories';
import type { SettingsService } from './service';

export class EditorError extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(String(body.error ?? 'error'));
  }
}

export interface RepositoryEditorDeps {
  settings: SettingsService;
  holder: ConfigHolder;
  store: { tasks: Pick<Store['tasks'], 'listLiveTasks'> };
  tracker: Tracker;
  codeHost: CodeHost;
  env: NodeJS.ProcessEnv;
}

export type PreviewBody = { op: 'add' | 'replace'; items: object[] } | { op: 'remove'; items: string[] };

const GITHUB_WRITE_OFF = 'github.write is false: the factory does not change GitHub.';

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function githubFailure(err: unknown): EditorError {
  const status = httpStatus(err);
  return new EditorError(502, { error: `GitHub answered${status ? ` ${status}` : ''}: ${errorMessage(err)}` });
}

export class RepositoryEditor {
  constructor(private readonly deps: RepositoryEditorDeps) {}

  async preview(body: PreviewBody): Promise<RepositoryPreviewDto> {
    const { text: old, hash } = await this.deps.settings.readFile();
    const edited = editRepositories(old, body.op satisfies RepositoryOp, body.items);
    if ('error' in edited) throw new EditorError(400, { error: edited.error });
    if (body.op === 'remove') {
      const refused = await this.refuseRemove(old, edited.names);
      if (refused) return { ...this.emptyCheck(), text: null, hash, diff: null, refused };
    }
    return {
      ...this.deps.settings.validate(edited.text),
      text: edited.text,
      hash,
      diff: lineDiff(old, edited.text),
      refused: null,
    };
  }

  async installations(app: string | undefined): Promise<InstallationListDto> {
    if (!app) throw new EditorError(400, { error: 'The query "app" is missing.' });
    const config = this.deps.holder.current();
    const settings = Object.hasOwn(config.github.apps, app) ? config.github.apps[app] : undefined;
    if (!settings) throw new EditorError(404, { error: `No App ${app} in github.apps.` });
    const missingEnv = [settings.appIdEnv, settings.privateKeyEnv].filter((n) => !this.deps.env[n]);
    if (missingEnv.length > 0) {
      throw new EditorError(422, { error: `The variables of the App ${app} are not set.`, missingEnv });
    }
    let list: Awaited<ReturnType<CodeHost['listInstallationRepositories']>>;
    try {
      list = await this.deps.codeHost.listInstallationRepositories({ kind: 'app', app, ...settings });
    } catch (err) {
      throw githubFailure(err);
    }
    const known = config.repositories.map((r) => r.repo);
    return {
      app,
      installations: list.map((i) => ({
        ...i,
        repositories: i.repositories.filter((r) => !known.some((k) => sameName(k, r.repo))),
      })),
    };
  }

  async check(item: object): Promise<CandidateCheckDto> {
    const { text } = await this.deps.settings.readFile();
    const candidate = this.applyItem(text, item);
    const checked = this.deps.settings.validate(candidate);
    if (checked.errors.length > 0) return { errors: checked.errors, missingEnv: checked.missingEnv, checks: [] };
    const { config, repo } = this.resolve(candidate, item);
    const checks = await checkRepository({ ...this.deps, agentNames: () => agentNamesOf(config) }, config, repo);
    return { errors: [], missingEnv: checked.missingEnv, checks };
  }

  async label(item: object): Promise<LabelResultDto> {
    const { text } = await this.deps.settings.readFile();
    const candidate = this.applyItem(text, item);
    const parsed = parseConfigText(candidate, this.deps.env);
    if (!parsed.ok) throw new EditorError(400, { error: 'The repository is not correct.', errors: parsed.errors });
    const repo = this.find(parsed.config, item);
    if (!this.deps.codeHost.write) throw new EditorError(409, { error: GITHUB_WRITE_OFF });
    if (repo.jira) throw new EditorError(400, { error: 'A repository with jira has no trigger label.' });
    try {
      const { created } = await this.deps.codeHost.createLabel(repo, repo.label);
      return { label: repo.label, created };
    } catch (err) {
      throw githubFailure(err);
    }
  }

  async export(repos: string[] | undefined, mode: 'written' | 'resolved'): Promise<RepositoryExportDto> {
    const { text } = await this.deps.settings.readFile();
    const result = mode === 'written' ? exportWritten(text, repos) : exportResolved(text, repos);
    if ('error' in result) throw new EditorError(400, { error: result.error });
    return result;
  }

  async import(importText: string): Promise<RepositoryImportDto> {
    const { text } = await this.deps.settings.readFile();
    const config = this.deps.holder.current();
    const base = this.deps.settings.validate(text).missingEnv;
    const result = importRows(
      text,
      importText,
      (candidate) => {
        const parsed = parseConfigText(candidate, this.deps.env);
        if (!parsed.ok) return { errors: parsed.errors, missingEnv: [] };
        const next = this.deps.settings.validate(candidate);
        const unknown = parsed.config.repositories.flatMap((r) =>
          r.runsOn.filter((l) => !config.runners.some((c) => runnerMatches(c, [l]))).map((l) => ({ repo: r.repo, l })),
        );
        const errors = [
          ...next.errors,
          ...unknown.map(({ repo, l }) => ({
            key: `repositories.${repo}.runsOn`,
            message: `No runner has the label ${l}.`,
          })),
        ];
        return { errors, missingEnv: next.missingEnv };
      },
      base,
    );
    if ('error' in result) throw new EditorError(400, { error: result.error });
    return result;
  }

  private emptyCheck() {
    return { errors: [], changed: [], restart: [], missingEnv: [] };
  }

  private async refuseRemove(text: string, names: string[]) {
    const known = repositoryItems(text).flatMap((i) => (typeof i.repo === 'string' ? [i.repo] : []));
    const repos = known.filter((k) => names.some((n) => sameName(k, n)));
    const tasks = (await this.deps.store.tasks.listLiveTasks(repos)).map((t) => ({
      repo: t.repo,
      issueKey: t.issueKey,
      issueUrl: t.issueUrl,
    }));
    if (tasks.length === 0) return null;
    return { reason: 'The repository has tasks that are not finished.', tasks };
  }

  private applyItem(text: string, item: object): string {
    const name = (item as { repo: string }).repo;
    const exists = repositoryItems(text).some((i) => typeof i.repo === 'string' && sameName(i.repo, name));
    const edited = editRepositories(text, exists ? 'replace' : 'add', [item]);
    if ('error' in edited) throw new EditorError(400, { error: edited.error });
    return edited.text;
  }

  private find(config: Config, item: object): RepoConfig {
    const name = (item as { repo: string }).repo;
    const repo = config.repositories.find((r) => sameName(r.repo, name));
    if (!repo) throw new EditorError(400, { error: `${name} is not in the configuration.` });
    return repo;
  }

  private resolve(text: string, item: object) {
    const parsed = parseConfigText(text, this.deps.env);
    if (!parsed.ok) throw new EditorError(400, { error: 'The repository is not correct.', errors: parsed.errors });
    return { config: parsed.config, repo: this.find(parsed.config, item) };
  }
}
