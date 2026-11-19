import { describe, expect, it } from 'vitest';
import { translatorFor } from '../src/translation/select';
import { SimTranslator } from '../src/translation/sim';

describe('translatorFor', () => {
  it('gives SimTranslator for the simulated agent and null for the CLI agents', () => {
    expect(translatorFor({ agent: 'simulated' })).toBeInstanceOf(SimTranslator);
    expect(translatorFor({ agent: 'claude-code' })).toBeNull();
    expect(translatorFor({ agent: 'copilot-cli' })).toBeNull();
  });
});
