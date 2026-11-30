#!/usr/bin/env node
// Draws a node of an Archify diagram as a stack of cards: "there can be many of these".
// Usage: node scripts/stack-nodes.mjs <file.svg|file.html>... -- <node-id>...
import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const split = args.indexOf('--');
if (split < 1 || split === args.length - 1) {
  console.error('Usage: stack-nodes.mjs <file>... -- <node-id>...');
  process.exit(1);
}
const files = args.slice(0, split);
const ids = args.slice(split + 1);
const OFFSETS = [12, 6];

for (const file of files) {
  let text = readFileSync(file, 'utf8').replace(/<g data-stack-of="[^"]*"[^>]*>[\s\S]*?<\/g><!--\/stack-->\n\s*/g, '');
  const cards = [];
  for (const id of ids) {
    const node = text.match(
      new RegExp(`<g id="node-${id}"[\\s\\S]*?<rect ([^>]*class="c-mask"[^>]*)/>\\s*<rect ([^>]*)/>`),
    );
    if (!node) throw new Error(`${file}: no node "${id}"`);
    const attr = (src, name) => src.match(new RegExp(`\\b${name}="([^"]*)"`))[1];
    const [x, y, w, h, rx] = ['x', 'y', 'width', 'height', 'rx'].map((n) => attr(node[1], n));
    const cls = attr(node[2], 'class');
    const width = attr(node[2], 'stroke-width');
    const rects = OFFSETS.map((d) => {
      const pos = `x="${+x + d}" y="${+y - d}" width="${w}" height="${h}" rx="${rx}"`;
      return `<rect ${pos} class="c-mask"/><rect ${pos} class="${cls}" stroke-width="${width}" opacity="0.85"/>`;
    }).join('');
    cards.push(`<g data-stack-of="${id}" aria-hidden="true" pointer-events="none">${rects}</g><!--/stack-->`);
  }
  const anchor = text.indexOf('<g data-graph-role="automatic-crossover"');
  if (anchor < 0) throw new Error(`${file}: no edge layer`);
  text = `${text.slice(0, anchor)}${cards.join('\n')}\n        ${text.slice(anchor)}`;
  writeFileSync(file, text);
  console.log(`Stacked ${ids.join(', ')} in ${file}`);
}
