import { describe, expect, it } from 'vitest';
import { lockFileText, parseLockFile } from '../src/runner/tool-lock-file';
import type { ToolLock } from '../src/runner/types';

const lock = (tool: string, request: string, extra: Partial<ToolLock> = {}): ToolLock => ({
  tool,
  request,
  version: `${request}.1`,
  backend: tool,
  platforms: { 'linux-x64': { url: `https://x/${tool}`, checksum: 'sha256:abc' } },
  options: null,
  ...extra,
});

describe('lockFileText', () => {
  it('has only the given tools, and a parse gives the same values', () => {
    const locks = [lock('aqua:anthropics/claude-code', '2.1'), lock('java', 'zulu-21', { options: { os: 'linux' } })];
    const text = lockFileText(locks);
    expect(text).toContain('lockfile_version = 5');
    expect(text).toContain('[[tools."aqua:anthropics/claude-code"]]');
    expect(text).not.toContain('jq');
    const requested = { 'aqua:anthropics/claude-code': '2.1', java: 'zulu-21' };
    expect(parseLockFile(text, requested)).toEqual(locks);
    expect(parseLockFile(lockFileText([locks[1]!]), { java: 'zulu-21' })).toEqual([locks[1]]);
  });
});

describe('parseLockFile', () => {
  const sample = `lockfile_version = 5

[[tools.jq]]
version = "1.7.1"
backend = "aqua:jqlang/jq"
specifiers = ["1.7"]

[tools.jq."platforms.linux-x64"]
checksum = "sha256:aaa"
url = "https://example.test/jq"
`;

  it('reads the output of mise lock', () => {
    expect(parseLockFile(sample, { jq: '1.7' })).toEqual([
      {
        tool: 'jq',
        request: '1.7',
        version: '1.7.1',
        backend: 'aqua:jqlang/jq',
        platforms: { 'linux-x64': { checksum: 'sha256:aaa', url: 'https://example.test/jq' } },
        options: null,
      },
    ]);
  });

  it('names a tool with no entry', () => {
    expect(() => parseLockFile(sample, { node: '24' })).toThrow(/tool node/);
  });
});
