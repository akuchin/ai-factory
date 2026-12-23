import { describe, expect, it } from 'vitest';
import { ClaudeCliTranslator } from '../src/translation/cli/claude';
import { CopilotCliTranslator } from '../src/translation/cli/copilot';
import { OpenCodeTranslator } from '../src/translation/cli/opencode';
import type { CliTools } from '../src/translation/cli/tools';
import { liveTranslators, translatorFor } from '../src/translation/select';
import { SimTranslator } from '../src/translation/sim';
import { cliConfig } from './helpers/translation-cli';

const tools = {} as CliTools;

describe('translatorFor', () => {
  it('gives the translator of the agent by its type', () => {
    const c = cliConfig('simulated');
    expect(translatorFor(c, 'simulated', tools)).toBeInstanceOf(SimTranslator);
    expect(translatorFor(c, 'claude-code', tools)).toBeInstanceOf(ClaudeCliTranslator);
    expect(translatorFor(c, 'team-claude', tools)).toBeInstanceOf(ClaudeCliTranslator);
    expect(translatorFor(c, 'copilot-cli', tools)).toBeInstanceOf(CopilotCliTranslator);
    expect(translatorFor(c, 'opencode', tools)).toBeInstanceOf(OpenCodeTranslator);
  });

  it('gives the models of the named agent', () => {
    const c = cliConfig('claude-code');
    expect(translatorFor(c, 'claude-code', tools).model).toBe('claude-code:haiku');
    expect(translatorFor(c, 'team-claude', tools).model).toBe('claude-code:team-haiku');
  });
});

describe('liveTranslators', () => {
  const repositories = [{ repo: 'a/team', agent: 'team-claude' }, { repo: 'a/plain' }];

  it('follows the current configuration of the holder', () => {
    let config = { ...cliConfig('simulated'), repositories };
    const live = liveTranslators({ current: () => config as never }, tools).forRepo('a/plain');
    const before = live?.model;
    config = { ...cliConfig('claude-code'), repositories };
    expect(live?.model).not.toBe(before);
    expect(live?.model).toBe(translatorFor(config, 'claude-code', tools).model);
  });

  it('uses the agent of the task repository', () => {
    const config = { ...cliConfig('claude-code'), repositories };
    const t = liveTranslators({ current: () => config as never }, tools);
    expect(t.forRepo('a/team')?.model).toBe('claude-code:team-haiku');
    expect(t.forRepo('a/plain')?.model).toBe('claude-code:haiku');
  });
});
