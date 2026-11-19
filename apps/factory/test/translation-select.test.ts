import { describe, expect, it } from 'vitest';
import { ClaudeCliTranslator } from '../src/translation/cli/claude';
import { CopilotCliTranslator } from '../src/translation/cli/copilot';
import { translatorFor } from '../src/translation/select';
import { SimTranslator } from '../src/translation/sim';
import { cliConfig } from './helpers/translation-cli';

describe('translatorFor', () => {
  it('gives the translator of the main agent', () => {
    expect(translatorFor(cliConfig('simulated'))).toBeInstanceOf(SimTranslator);
    expect(translatorFor(cliConfig('claude-code'))).toBeInstanceOf(ClaudeCliTranslator);
    expect(translatorFor(cliConfig('copilot-cli'))).toBeInstanceOf(CopilotCliTranslator);
  });
});
