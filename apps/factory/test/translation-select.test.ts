import { describe, expect, it } from 'vitest';
import { ClaudeCliTranslator } from '../src/translation/cli/claude';
import { CopilotCliTranslator } from '../src/translation/cli/copilot';
import { OpenCodeTranslator } from '../src/translation/cli/opencode';
import { liveTranslators, translatorFor } from '../src/translation/select';
import { SimTranslator } from '../src/translation/sim';
import { cliConfig } from './helpers/translation-cli';

describe('translatorFor', () => {
  it('gives the translator of the agent by its type', () => {
    const c = cliConfig('simulated');
    expect(translatorFor(c, 'simulated')).toBeInstanceOf(SimTranslator);
    expect(translatorFor(c, 'claude-code')).toBeInstanceOf(ClaudeCliTranslator);
    expect(translatorFor(c, 'team-claude')).toBeInstanceOf(ClaudeCliTranslator);
    expect(translatorFor(c, 'copilot-cli')).toBeInstanceOf(CopilotCliTranslator);
    expect(translatorFor(c, 'opencode')).toBeInstanceOf(OpenCodeTranslator);
  });

  it('gives the models of the named agent', () => {
    const c = cliConfig('claude-code');
    expect(translatorFor(c, 'claude-code').model).toBe('claude-code:haiku');
    expect(translatorFor(c, 'team-claude').model).toBe('claude-code:team-haiku');
  });
});

describe('liveTranslators', () => {
  const repositories = [{ repo: 'a/team', agent: 'team-claude' }, { repo: 'a/plain' }];

  it('follows the current configuration of the holder', () => {
    let config = { ...cliConfig('simulated'), repositories };
    const live = liveTranslators({ current: () => config as never }).forRepo('a/plain');
    const before = live?.model;
    config = { ...cliConfig('claude-code'), repositories };
    expect(live?.model).not.toBe(before);
    expect(live?.model).toBe(translatorFor(config, 'claude-code').model);
  });

  it('uses the agent of the task repository', () => {
    const config = { ...cliConfig('claude-code'), repositories };
    const t = liveTranslators({ current: () => config as never });
    expect(t.forRepo('a/team')?.model).toBe('claude-code:team-haiku');
    expect(t.forRepo('a/plain')?.model).toBe('claude-code:haiku');
  });
});
