import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { TranslationLang } from '@ai-factory/shared';
import type { ContainerAgentSettings } from '../../agent/container-agent';
import { firstCredential } from '../../agent/first-credential';
import type { AgentStream } from '../../agent/types';
import type { Config } from '../../config';
import { FACTORY_PROMPTS_DIR } from '../../prompts/source';
import { errorMessage, log } from '../../util';
import type { TranslationItem, Translator } from '../types';
import { runLabel } from '../../runner/docker';
import { runOnce } from './docker-once';
import { type CliTools, toolArgs } from './tools';

type TranslationSettings = Config['translation'];

const NOT_A_LIST = 'The translator answer is not a JSON list.';
const FENCED = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/;
const COMMENT_HASH = 'comment';

function parseList(text: string): unknown[] | null {
  const t = text.trim();
  const body = FENCED.exec(t)?.[1] ?? t;
  try {
    const v: unknown = JSON.parse(body);
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function validElements(list: unknown[], sent: ReadonlySet<string>): { hash: string; text: string }[] {
  const seen = new Set<string>();
  const out: { hash: string; text: string }[] = [];
  for (const e of list) {
    if (typeof e !== 'object' || e === null) continue;
    const { hash, text } = e as { hash?: unknown; text?: unknown };
    if (typeof hash !== 'string' || typeof text !== 'string' || !sent.has(hash) || seen.has(hash)) continue;
    seen.add(hash);
    out.push({ hash, text });
  }
  return out;
}

export abstract class CliTranslator implements Translator {
  protected abstract readonly id: 'claude-code' | 'copilot-cli' | 'opencode';
  protected abstract readonly label: string;
  protected readonly defaultCredentialAs: string | undefined = undefined;

  constructor(
    protected readonly settings: ContainerAgentSettings,
    protected readonly translation: TranslationSettings,
    private readonly cliTools: CliTools,
    protected readonly env: NodeJS.ProcessEnv = process.env,
    protected readonly agentName?: string,
  ) {}

  protected get modelId(): string {
    return this.settings.models[this.translation.level];
  }

  get model(): string {
    return this.modelId ? `${this.id}:${this.modelId}` : this.id;
  }

  protected credentials(): Record<string, string> {
    const [name, value] = firstCredential(
      this.settings.credentialEnv,
      this.env,
      this.agentName ?? this.id,
      this.defaultCredentialAs,
    );
    return { [name]: value };
  }

  protected abstract command(model: string | null): string[];

  protected abstract answer(stdout: string): { text: string; costUsd: number };

  protected streamAnswer(parser: AgentStream, stdout: string): { text: string; costUsd: number } {
    for (const line of stdout.split('\n')) parser.push(line);
    const r = parser.result;
    if (!r || r.isError) throw this.answerError(r?.text);
    return { text: r.text, costUsd: parser.usage().costUsd };
  }

  protected answerError(text: unknown): Error {
    return new Error(`${this.label} returned an error: ${String(text ?? 'no result').slice(0, 300)}`);
  }

  translateBlocks(lang: TranslationLang, items: TranslationItem[]): Promise<{ hash: string; text: string }[]> {
    return this.call(`Target language: ${lang}`, items);
  }

  async translateComment(text: string, from: TranslationLang | 'en', to: TranslationLang | 'en'): Promise<string> {
    const [first] = await this.call(`Translate a comment from ${from} to ${to}.\nTarget language: ${to}`, [
      { hash: COMMENT_HASH, kind: 'text', text },
    ]);
    if (!first) throw new Error('The translator gave no translation of the comment.');
    return first.text;
  }

  private async call(header: string, items: TranslationItem[]): Promise<{ hash: string; text: string }[]> {
    const secrets = this.credentials();
    const containerName = `factory-translate-${randomBytes(6).toString('hex')}`;
    try {
      return await this.runIn(containerName, secrets, header, items);
    } finally {
      await this.cliTools
        .remove(containerName)
        .catch((err) => log('translation', `Cannot remove the tools of ${containerName}: ${errorMessage(err)}`));
    }
  }

  private async runIn(
    containerName: string,
    secrets: Record<string, string>,
    header: string,
    items: TranslationItem[],
  ): Promise<{ hash: string; text: string }[]> {
    const { image, tools = {} } = this.settings;
    const installed = Object.keys(tools).length > 0 ? await this.cliTools.install(containerName, image, tools) : null;
    const args = [
      'run',
      '--rm',
      '-i',
      '--init',
      '--pull=missing',
      '--name',
      containerName,
      ...runLabel(containerName),
      ...(installed ? toolArgs(installed) : []),
      ...Object.keys(secrets).flatMap((name) => ['--env', name]),
      image,
      ...this.command(this.modelId || null),
    ];
    const prompt = await readFile(`${FACTORY_PROMPTS_DIR}/translate.md`, 'utf8');
    const stdin = [
      prompt.trim(),
      '',
      header,
      `Glossary (keep in English): ${this.translation.glossary.join(', ')}`,
      '',
      'Input:',
      JSON.stringify(items.map(({ hash, kind, text }) => ({ hash, kind, text }))),
      '',
    ].join('\n');
    const hide = (s: string) => Object.values(secrets).reduce((t, v) => t.split(v).join('[redacted]'), s);
    const r = await runOnce(args, {
      stdin,
      env: secrets,
      maxSeconds: this.translation.maxSeconds,
      containerName,
    });
    if (r.timedOut) throw new Error(`The translation took more than ${this.translation.maxSeconds} seconds.`);
    if (r.exitCode !== 0) {
      throw new Error(
        hide(`The translator container stopped with exit code ${r.exitCode}: ${r.stderrTail.join('\n')}`),
      );
    }
    let answer: { text: string; costUsd: number };
    try {
      answer = this.answer(r.stdout);
    } catch (err) {
      throw new Error(hide(errorMessage(err)));
    }
    if (answer.costUsd > this.translation.maxCostUsd) {
      log(
        'translation',
        `Warning: the translation cost $${answer.costUsd}, above the limit of $${this.translation.maxCostUsd}.`,
      );
    }
    const list = parseList(answer.text);
    if (!list) throw new Error(NOT_A_LIST);
    return validElements(list, new Set(items.map((i) => i.hash)));
  }
}
