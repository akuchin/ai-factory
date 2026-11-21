import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SyntaxKind } from 'typescript/unstable/ast';
import type { FunctionDeclaration, Node, VariableDeclaration } from 'typescript/unstable/ast';
import { API } from 'typescript/unstable/sync';
import { afterAll, describe, expect, it } from 'vitest';

const temporalDir = resolve(__dirname, '../src/temporal');
const workflowDir = join(temporalDir, 'workflow');
const tsFiles = (dir: string) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => join(dir, f));

interface Fn {
  name: string;
  lines: number;
}

// TypeScript 7 has no JavaScript compiler API. This is its unstable API: it starts the native compiler.
const api = new API({ cwd: resolve(__dirname, '..') });
afterAll(() => api.close());

const LEADING_TRIVIA = /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/;
const FUNCTIONS = new Set([SyntaxKind.FunctionDeclaration, SyntaxKind.ArrowFunction, SyntaxKind.FunctionExpression]);

const functionsOf = (file: string): Fn[] => {
  const snapshot = api.updateSnapshot({ openProject: resolve(__dirname, '../tsconfig.json') });
  const source = snapshot.getProjects()[0]?.program.getSourceFile(file);
  if (!source) throw new Error(`The program has no file ${file}.`);
  const text = source.text;
  const lineOf = (pos: number) => text.slice(0, pos).split('\n').length;
  const out: Fn[] = [];
  const visit = (node: Node, parent: Node | undefined) => {
    if (FUNCTIONS.has(node.kind)) {
      const start = node.pos + (LEADING_TRIVIA.exec(text.slice(node.pos))?.[0].length ?? 0);
      const own = node.kind === SyntaxKind.FunctionDeclaration ? (node as FunctionDeclaration).name?.text : undefined;
      const assigned =
        parent?.kind === SyntaxKind.VariableDeclaration ? (parent as VariableDeclaration).name : undefined;
      const name = own ?? (assigned && 'text' in assigned ? String(assigned.text) : '(anonymous)');
      out.push({ name, lines: lineOf(node.end) - lineOf(start) + 1 });
    }
    node.forEachChild((child) => visit(child, node));
  };
  visit(source, undefined);
  return out;
};

describe('workflow size', () => {
  it('R1: no file in temporal/ or temporal/workflow/ has more than 600 lines', () => {
    const big = [...tsFiles(temporalDir), ...tsFiles(workflowDir)]
      .map((f) => ({ f: f.slice(temporalDir.length + 1), lines: readFileSync(f, 'utf8').split('\n').length }))
      .filter((x) => x.lines > 600);
    expect(big).toEqual([]);
  });

  it('R2: a workflow has less than 150 lines, any other function not more than 120', () => {
    const long = tsFiles(workflowDir).flatMap((f) =>
      functionsOf(f)
        .filter((fn) => fn.lines > (fn.name === 'taskWorkflow' || fn.name === 'epicWorkflow' ? 149 : 120))
        .map((fn) => `${f.slice(workflowDir.length + 1)}: ${fn.name} has ${fn.lines} lines`),
    );
    expect(long).toEqual([]);
  });

  it('finds the two workflows', () => {
    const names = tsFiles(workflowDir).flatMap((f) => functionsOf(f).map((fn) => fn.name));
    expect(names).toContain('taskWorkflow');
    expect(names).toContain('epicWorkflow');
  });
});
