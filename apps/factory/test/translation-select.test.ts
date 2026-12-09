import { describe, expect, it } from 'vitest';
import { ClaudeCliTranslator } from '../src/translation/cli/claude';
import { CopilotCliTranslator } from '../src/translation/cli/copilot';
import { OpenCodeTranslator } from '../src/translation/cli/opencode';
import { liveTranslator, translatorFor } from '../src/translation/select';
import { SimTranslator } from '../src/translation/sim';
import { cliConfig } from './helpers/translation-cli';

describe('translatorFor', () => {
  it('gives the translator of the main agent', () => {
    expect(translatorFor(cliConfig('simulated'))).toBeInstanceOf(SimTranslator);
    expect(translatorFor(cliConfig('claude-code'))).toBeInstanceOf(ClaudeCliTranslator);
    expect(translatorFor(cliConfig('copilot-cli'))).toBeInstanceOf(CopilotCliTranslator);
    expect(translatorFor(cliConfig('opencode'))).toBeInstanceOf(OpenCodeTranslator);
  });
});

describe('liveTranslator', () => {
  it('follows the current configuration of the holder', () => {
    let config = cliConfig('simulated');
    const live = liveTranslator({ current: () => config });
    const before = live.model;
    config = cliConfig('claude-code');
    expect(live.model).not.toBe(before);
    expect(live.model).toBe(translatorFor(config).model);
  });
});
