import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Comment, judgeComments, scanTypeScriptComments, scanVueComments } from './helpers/comments';

const root = resolve(__dirname, '../../..');
const MAX_WHY_COMMENTS = 300;

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules') return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith('.ts') || name.endsWith('.vue') ? [path] : [];
  });

const scannedFolders = (): string[] =>
  [
    ...readdirSync(join(root, 'apps')).flatMap((app) => ['src', 'test'].map((d) => join(root, 'apps', app, d))),
    ...readdirSync(join(root, 'packages')).map((p) => join(root, 'packages', p, 'src')),
  ].filter((d) => {
    try {
      return statSync(d).isDirectory();
    } catch {
      return false;
    }
  });

const find = (text: string, kind: 'ts' | 'vue'): Comment[] =>
  kind === 'vue' ? scanVueComments(text) : scanTypeScriptComments(text);

const findComments = (text: string, kind: 'ts' | 'vue'): { line: number; text: string }[] =>
  find(text, kind).map(({ line, text: t }) => ({ line, text: t }));

const lines = (text: string, kind: 'ts' | 'vue' = 'ts') => findComments(text, kind).map((c) => c.line);

const report = (path: string, forbidden: { line: number }[]): string[] => forbidden.map((c) => `${path}:${c.line}`);

const scanRepository = () => {
  const forbidden: string[] = [];
  let whyCount = 0;
  for (const file of scannedFolders().flatMap(sourceFiles)) {
    const verdict = judgeComments(find(readFileSync(file, 'utf8'), file.endsWith('.vue') ? 'vue' : 'ts'));
    forbidden.push(...report(relative(root, file), verdict.forbidden));
    whyCount += verdict.whyCount;
  }
  return { forbidden, whyCount };
};

describe('the comment scanner', () => {
  it('ignores // and /* in strings', () => {
    expect(lines(`const a = '//';\nconst b = "/*";`)).toEqual([]);
  });

  it('ignores // in a template literal and in its substitution', () => {
    const text = ['const a = `x // ', '$', '{"//"} y // ', '$', '{1} z`;\n// real'].join('');
    expect(lines(text)).toEqual([2]);
  });

  it('ignores a regular expression with //', () => {
    expect(lines('const r = /\\/\\//g;\nconst s = x.replace(/\\/\\*/, "");')).toEqual([]);
  });

  it('does not take a division for a regular expression', () => {
    expect(lines('const x = a / b / c // c')).toEqual([1]);
  });

  it('gives the line of a comment', () => {
    expect(lines('a;\n\n// one\nb; /* two\nthree */')).toEqual([3, 4]);
  });

  it('gives the line of a comment in a .vue file', () => {
    const vue = [
      '<template>',
      '  <p>x</p>',
      '</template>',
      '<script setup lang="ts">',
      '// c',
      'const a = 1;',
      '</script>',
    ];
    expect(lines(vue.join('\n'), 'vue')).toEqual([5]);
    const withHtml = [
      '<script setup lang="ts">',
      'const a = 1;',
      '</script>',
      '<template>',
      '  <!-- x -->',
      '</template>',
    ];
    expect(lines(withHtml.join('\n'), 'vue')).toEqual([5]);
  });

  it('permits why:, a continuation line, directives, and a shebang', () => {
    const text = [
      '#!/usr/bin/env node',
      '// why: x',
      '// more of x',
      '/** why: y */',
      '// biome-ignore lint/x: y',
      '// @ts-expect-error y',
    ].join('\n');
    const verdict = judgeComments(find(text, 'ts'));
    expect(verdict.forbidden).toEqual([]);
    expect(verdict.whyCount).toBe(2);
  });

  it('forbids other comments', () => {
    const text = [
      '// The x',
      '/** A y */',
      '// why: x',
      'code(); // after code',
      'a();',
      '// why: z',
      'b(); // not a continuation',
    ].join('\n');
    expect(judgeComments(find(text, 'ts')).forbidden.map((c) => c.line)).toEqual([1, 2, 4, 7]);
  });

  it('permits a JSDoc block that starts with why:', () => {
    expect(judgeComments(find('/**\n * why: a\n */', 'ts')).forbidden).toEqual([]);
    expect(judgeComments(find('/**\n * A a\n */', 'ts')).forbidden).toHaveLength(1);
  });

  it('forbids a template comment that is not why:', () => {
    const vue = '<template>\n  <!-- a -->\n  <!-- why: b -->\n</template>';
    expect(judgeComments(find(vue, 'vue')).forbidden.map((c) => c.line)).toEqual([2]);
  });

  it('reports each comment as path:line', () => {
    expect(report('apps/x/src/a.ts', judgeComments(find('a;\n// x\n// y', 'ts')).forbidden)).toEqual([
      'apps/x/src/a.ts:2',
      'apps/x/src/a.ts:3',
    ]);
  });
});

describe('the comments of the repository', () => {
  const result = scanRepository();

  it('has only tool directives and why: comments', () => {
    expect(result.forbidden).toEqual([]);
  });

  it(`has fewer than ${MAX_WHY_COMMENTS} why: comments`, () => {
    expect(result.whyCount).toBeLessThan(MAX_WHY_COMMENTS);
  });
});
