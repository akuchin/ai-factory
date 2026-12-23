import { describe, expect, it } from 'vitest';
import { agentIcon } from '../src/agent';

describe('agentIcon', () => {
  it('gives nothing for an unknown agent', () => {
    expect(agentIcon('codex')).toBeUndefined();
    expect(agentIcon('')).toBeUndefined();
    expect(agentIcon('constructor')).toBeUndefined();
  });
});
