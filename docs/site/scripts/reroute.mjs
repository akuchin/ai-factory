#!/usr/bin/env node
// Draws the given arrows of an Archify diagram along fixed points. Use it only where the Archify router finds no clean path.
// Usage: node scripts/reroute.mjs <diagram.reroute.json> <file.svg|file.html>...
// The JSON maps an edge id to {"points": [[x, y], ...], "label": [x, y], "text": "optional new label text"}. The first point must be on the edge of the
// "from" node and the last point on the edge of the "to" node. If a new build moves a node, the script stops with an error.
import { readFileSync, writeFileSync } from 'node:fs';

const RADIUS = 8;
const [configFile, ...files] = process.argv.slice(2);
if (!configFile || files.length === 0) {
  console.error('Usage: reroute.mjs <diagram.reroute.json> <file>...');
  process.exit(1);
}
const config = JSON.parse(readFileSync(configFile, 'utf8'));
const attr = (src, name) => src.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
const round = (n) => Math.round(n * 10) / 10;
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function nodeBox(text, id, file) {
  const node = text.match(new RegExp(`<g id="node-${id}"[\\s\\S]*?<rect ([^>]*)>`));
  if (!node) throw new Error(`${file}: no node "${id}"`);
  const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((n) => Number(attr(node[1], n)));
  return { x, y, w, h };
}

function onEdge([px, py], b) {
  const near = (a, c) => Math.abs(a - c) < 0.6;
  const inX = px >= b.x - 0.6 && px <= b.x + b.w + 0.6;
  const inY = py >= b.y - 0.6 && py <= b.y + b.h + 0.6;
  return ((near(py, b.y) || near(py, b.y + b.h)) && inX) || ((near(px, b.x) || near(px, b.x + b.w)) && inY);
}

function pathData(points) {
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i];
    if (i === points.length - 1) {
      d += ` L ${x} ${y}`;
      break;
    }
    const [px, py] = points[i - 1];
    const [nx, ny] = points[i + 1];
    const r = Math.min(RADIUS, Math.hypot(x - px, y - py) / 2, Math.hypot(nx - x, ny - y) / 2);
    const inX = x - Math.sign(x - px) * r;
    const inY = y - Math.sign(y - py) * r;
    const outX = x + Math.sign(nx - x) * r;
    const outY = y + Math.sign(ny - y) * r;
    d += ` L ${round(inX)} ${round(inY)} Q ${x} ${y} ${round(outX)} ${round(outY)}`;
  }
  return d;
}

for (const file of files) {
  let text = readFileSync(file, 'utf8');
  for (const [id, { points, label, text: newLabel }] of Object.entries(config)) {
    const pathRe = new RegExp(`<path [^>]*data-edge-id="${id}"[^>]*>`);
    const path = text.match(pathRe)?.[0];
    if (!path) throw new Error(`${file}: no edge "${id}"`);
    for (const [end, point] of [
      ['from', points[0]],
      ['to', points.at(-1)],
    ]) {
      const node = attr(path, `data-edge-${end}`);
      if (!onEdge(point, nodeBox(text, node, file))) {
        throw new Error(
          `${file}: edge "${id}": point ${point} is not on the edge of node "${node}". Measure the points again.`,
        );
      }
    }
    const newPath = path
      .replace(
        /data-composition-points="[^"]*"/,
        `data-composition-points="${points.map((p) => p.join(',')).join(';')}"`,
      )
      .replace(/data-composition-routing="[^"]*"/, 'data-composition-routing="reroute"')
      .replace(/ d="[^"]*"/, ` d="${pathData(points)}"`);
    text = text.replace(pathRe, newPath);
    const groupRe = new RegExp(`(<g [^>]*data-edge-id="${id}"[^>]*>\\s*<rect )([^>]*)(>\\s*<text )([^>]*)(>)`);
    const group = text.match(groupRe);
    if (!group) throw new Error(`${file}: no label of edge "${id}"`);
    const oldLabel = attr(path, 'data-edge-label') ?? '';
    const width = newLabel
      ? (Number(attr(group[2], 'width')) * newLabel.length) / Math.max(oldLabel.length, 1)
      : Number(attr(group[2], 'width'));
    const height = Number(attr(group[2], 'height'));
    const rect = group[2]
      .replace(/\bx="[^"]*"/, `x="${round(label[0] - width / 2)}"`)
      .replace(/\by="[^"]*"/, `y="${round(label[1] - height / 2)}"`)
      .replace(/\bwidth="[^"]*"/, `width="${round(width)}"`);
    const txt = group[4].replace(/\bx="[^"]*"/, `x="${label[0]}"`).replace(/\by="[^"]*"/, `y="${round(label[1] + 3)}"`);
    text = text.replace(groupRe, `${group[1]}${rect}${group[3]}${txt}${group[5]}`);
    if (newLabel) {
      text = text
        .replace(new RegExp(`(<text [^>]*>)${escapeRegExp(oldLabel)}(</text>)`), `$1${newLabel}$2`)
        .replaceAll(`data-edge-label="${oldLabel}"`, `data-edge-label="${newLabel}"`);
    }
  }
  writeFileSync(file, text);
  console.log(`Rerouted ${Object.keys(config).join(', ')} in ${file}`);
}
