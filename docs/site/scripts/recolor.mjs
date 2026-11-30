#!/usr/bin/env node
// Archify has no palette setting. This script draws the "person decides" nodes and arrows in blue, not in red
// (Archify draws them as "security"), and the dashed arrows in grey.
// Usage: node scripts/recolor.mjs <file.svg|file.html>...
import { readFileSync, writeFileSync } from 'node:fs';

const LIGHT = { stroke: '#2563eb', fill: 'rgba(37, 99, 235, 0.10)', dashed: '#64748b' };
const DARK = { stroke: '#7aa2ff', fill: 'rgba(122, 162, 255, 0.16)', dashed: '#94a3b8' };
const vars = (c) =>
  `--security-stroke: ${c.stroke} !important; --security-fill: ${c.fill} !important; --arrow-security: ${c.stroke} !important; --arrow-dashed: ${c.dashed} !important;`;
const css = `/*recolor*/:root, [data-theme="dark"] { ${vars(DARK)} } [data-theme="light"] { ${vars(LIGHT)} }/*/recolor*/`;

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('Usage: recolor.mjs <file>...');
  process.exit(1);
}
for (const file of files) {
  let text = readFileSync(file, 'utf8').replace(/\/\*recolor\*\/[\s\S]*?\/\*\/recolor\*\//g, '');
  const end = text.lastIndexOf('</style>');
  if (end < 0) throw new Error(`${file}: no <style>`);
  text = `${text.slice(0, end)}${css}${text.slice(end)}`;
  writeFileSync(file, text);
  console.log(`Recolored ${file}`);
}
