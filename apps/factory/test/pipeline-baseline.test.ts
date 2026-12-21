import { describe, expect, it } from 'vitest';
import { resolvePipeline } from '@ai-factory/shared';
import { defaultPipeline } from './helpers/defaults';

describe('baselineCheck setting', () => {
  it('is true in the defaults', () => {
    expect(defaultPipeline('simulated').baselineCheck).toBe(true);
  });

  it('resolves to false for an old stored pipeline', () => {
    const { baselineCheck: _drop, ...old } = defaultPipeline('simulated');
    expect(resolvePipeline(old as Parameters<typeof resolvePipeline>[0]).baselineCheck).toBe(false);
  });
});
