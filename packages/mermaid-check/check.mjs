#!/usr/bin/env node
/**
 * Checks the syntax of the Mermaid diagrams in Markdown files.
 *
 * Usage:
 *   mermaid-check spec.md [more.md ...]   human text, exit code 1 if a diagram is not correct
 *   mermaid-check --json < spec.md         JSON array: [{ "index": 1, "line": 12, "message": "..." }]
 *
 * The agent runs it in its container. The factory runs the same file in a child process.
 * The reason for a separate process: jsdom sets a global "window", and other libraries then act as in a browser.
 * "index" is the number of the diagram in the file, from 1. "line" is the first line of the fence, from 0.
 */
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import MarkdownIt from 'markdown-it';

const { window } = new JSDOM('');
globalThis.window = window;
globalThis.document = window.document;
const { default: mermaid } = await import('mermaid');
mermaid.initialize({ startOnLoad: false });

const md = new MarkdownIt();

/** Returns the diagrams of a Markdown text: the fences with the info "mermaid". */
function diagrams(text) {
  return md
    .parse(text, {})
    .filter((t) => t.type === 'fence' && t.info.trim().split(/\s+/)[0] === 'mermaid')
    .map((t, i) => ({ index: i + 1, line: t.map ? t.map[0] : 0, source: t.content }));
}

async function check(text) {
  const errors = [];
  for (const d of diagrams(text)) {
    try {
      await mermaid.parse(d.source);
    } catch (err) {
      const message = String(err?.message ?? err)
        .split('\n')
        .slice(0, 6)
        .join('\n');
      errors.push({ index: d.index, line: d.line, message });
    }
  }
  return errors;
}

const args = process.argv.slice(2);
const json = args.includes('--json');
const files = args.filter((a) => a !== '--json');

if (json) {
  const text = files.length ? readFileSync(files[0], 'utf8') : readFileSync(0, 'utf8');
  process.stdout.write(JSON.stringify(await check(text)));
  process.exit(0);
}

if (files.length === 0) {
  console.error('Usage: mermaid-check <file.md> [more files]   or   mermaid-check --json < file.md');
  process.exit(2);
}
let failed = 0;
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  const count = diagrams(text).length;
  const errors = await check(text);
  for (const e of errors) console.log(`${f}:${e.line + 1}: diagram ${e.index} is not correct:\n${e.message}\n`);
  if (errors.length === 0) console.log(`${f}: ${count} diagrams, all correct.`);
  failed += errors.length;
}
process.exit(failed ? 1 : 0);
