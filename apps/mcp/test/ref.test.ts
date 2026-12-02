import { describe, expect, it } from 'vitest';
import { parseRef } from '../src/ref';

describe('parseRef', () => {
  it.each([
    ['42', { form: 'id', id: 42 }],
    ['https://ai.example.com/tasks/296', { form: 'id', id: 296 }],
    ['http://localhost:8080/tasks/7/', { form: 'id', id: 7 }],
    ['acme/app#42', { form: 'issue', repo: 'acme/app', issueNumber: 42 }],
    ['https://github.com/acme/app/pull/9', { form: 'pr', repo: 'acme/app', prNumber: 9 }],
    ['PROJ-123', { form: 'key', key: 'PROJ-123' }],
  ])('%s', (text, want) => {
    expect(parseRef(text)).toEqual(want);
  });

  it.each(['', 'hello world', 'https://example.com/other', 'a/b', '#5'])('rejects %j', (text) => {
    expect(parseRef(text)).toBeNull();
  });
});
