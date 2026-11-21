import { LanguageVariant, SyntaxKind } from 'typescript/unstable/ast';
import { createScanner } from 'typescript/unstable/ast/scanner';

export interface Comment {
  line: number;
  text: string;
  alone: boolean;
  pos: number;
  end: number;
}

const NOT_END_OF_EXPRESSION = new Set<SyntaxKind>([
  SyntaxKind.ReturnKeyword,
  SyntaxKind.TypeOfKeyword,
  SyntaxKind.VoidKeyword,
  SyntaxKind.DeleteKeyword,
  SyntaxKind.ThrowKeyword,
  SyntaxKind.CaseKeyword,
  SyntaxKind.InKeyword,
  SyntaxKind.OfKeyword,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.NewKeyword,
  SyntaxKind.ElseKeyword,
  SyntaxKind.DoKeyword,
  SyntaxKind.YieldKeyword,
  SyntaxKind.AwaitKeyword,
  SyntaxKind.ExtendsKeyword,
]);

const END_OF_EXPRESSION = new Set<SyntaxKind>([
  SyntaxKind.NumericLiteral,
  SyntaxKind.BigIntLiteral,
  SyntaxKind.StringLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateTail,
  SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.CloseParenToken,
  SyntaxKind.CloseBracketToken,
  SyntaxKind.CloseBraceToken,
  SyntaxKind.PlusPlusToken,
  SyntaxKind.MinusMinusToken,
]);

const endsExpression = (kind: SyntaxKind): boolean => {
  if (END_OF_EXPRESSION.has(kind)) return true;
  if (kind >= SyntaxKind.FirstKeyword && kind <= SyntaxKind.LastKeyword) return !NOT_END_OF_EXPRESSION.has(kind);
  return kind === SyntaxKind.Identifier || kind === SyntaxKind.PrivateIdentifier;
};

export const scanTypeScriptComments = (text: string): Comment[] => {
  const scanner = createScanner(false, LanguageVariant.Standard, text);
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (pos: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((lineStarts[mid] ?? 0) <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const comments: Comment[] = [];
  const stack: ('brace' | 'template')[] = [];
  let last: SyntaxKind | undefined;
  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    if (kind === SyntaxKind.SingleLineCommentTrivia || kind === SyntaxKind.MultiLineCommentTrivia) {
      const start = scanner.getTokenStart();
      const line = lineOf(start);
      const alone = text.slice(lineStarts[line - 1], start).trim() === '';
      comments.push({ line, text: scanner.getTokenText(), alone, pos: start, end: scanner.getTokenEnd() });
      continue;
    }
    if (kind === SyntaxKind.WhitespaceTrivia || kind === SyntaxKind.NewLineTrivia) continue;
    let current: SyntaxKind = kind;
    if (
      (kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) &&
      (last === undefined || !endsExpression(last))
    ) {
      current = scanner.reScanSlashToken();
    } else if (kind === SyntaxKind.TemplateHead) {
      stack.push('template');
    } else if (kind === SyntaxKind.OpenBraceToken) {
      stack.push('brace');
    } else if (kind === SyntaxKind.CloseBraceToken) {
      if (stack.pop() === 'template') {
        current = scanner.reScanTemplateToken(false);
        if (current === SyntaxKind.TemplateMiddle) stack.push('template');
      }
    }
    last = current;
  }
  return comments;
};

const lineOfIndex = (text: string, index: number): number => {
  let line = 1;
  for (let i = 0; i < index; i++) if (text[i] === '\n') line++;
  return line;
};

export const scanVueComments = (text: string): Comment[] => {
  const out: Comment[] = [];
  const script = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
  for (let m = script.exec(text); m; m = script.exec(text)) {
    const bodyStart = m.index + m[0].indexOf('>') + 1;
    const offset = lineOfIndex(text, bodyStart) - 1;
    for (const c of scanTypeScriptComments(m[1] ?? ''))
      out.push({ ...c, line: c.line + offset, pos: c.pos + bodyStart, end: c.end + bodyStart });
  }
  const template = /<template\b[^>]*>([\s\S]*)<\/template>/.exec(text);
  if (template) {
    const bodyStart = template.index + template[0].indexOf('>') + 1;
    const html = /<!--[\s\S]*?-->/g;
    const body = template[1] ?? '';
    for (let m = html.exec(body); m; m = html.exec(body)) {
      out.push({
        line: lineOfIndex(text, bodyStart + m.index),
        text: m[0],
        alone: true,
        pos: bodyStart + m.index,
        end: bodyStart + m.index + m[0].length,
      });
    }
  }
  return out.sort((a, b) => a.line - b.line);
};

const DIRECTIVE = ['biome-ignore', '@ts-expect-error'];

const bodyOf = (text: string): string => {
  if (text.startsWith('<!--')) return text.slice(4).trimStart();
  const inner = text.startsWith('//') ? text.slice(2) : text.replace(/^\/\*+/, '');
  return inner.trimStart().replace(/^\*\s*/, '');
};

export const isWhy = (c: Comment): boolean => bodyOf(c.text).startsWith('why:');

export interface Verdict {
  forbidden: Comment[];
  whyCount: number;
}

export const judgeComments = (found: Comment[]): Verdict => {
  const forbidden: Comment[] = [];
  let whyCount = 0;
  let continuing = false;
  let previousLine = -1;
  for (const c of found) {
    const body = bodyOf(c.text);
    const isSingle = c.text.startsWith('//');
    const adjacent = c.alone && c.line === previousLine + 1;
    previousLine = c.line + (c.text.split('\n').length - 1);
    if (body.startsWith('why:')) {
      whyCount++;
      continuing = isSingle;
    } else if (DIRECTIVE.some((d) => body.startsWith(d))) {
      continuing = false;
    } else if (isSingle && continuing && adjacent) {
    } else {
      continuing = false;
      forbidden.push(c);
    }
  }
  return { forbidden, whyCount };
};
