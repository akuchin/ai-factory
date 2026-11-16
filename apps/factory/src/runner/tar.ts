/**
 * A small tar writer and reader. "docker cp" sends and receives tar streams.
 * The writer makes ustar archives with regular files only.
 * The reader also understands PAX headers, because Docker uses them for long names.
 */
import type { FileBundle } from './types';

const BLOCK = 512;
const enc = new TextEncoder();
const dec = new TextDecoder();

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, '0') + '\0';
}

function header(path: string, size: number, mode: number, type: '0' | '5'): Uint8Array {
  const h = new Uint8Array(BLOCK);
  let name = path;
  let prefix = '';
  if (enc.encode(name).length > 100) {
    const cut = path.lastIndexOf('/', 155);
    if (cut <= 0 || enc.encode(path.slice(cut + 1)).length > 100)
      throw new Error(`The path is too long for tar: ${path}`);
    prefix = path.slice(0, cut);
    name = path.slice(cut + 1);
  }
  const put = (offset: number, text: string) => h.set(enc.encode(text), offset);
  put(0, name);
  put(100, octal(mode, 8));
  put(108, octal(1000, 8));
  put(116, octal(1000, 8));
  put(124, octal(size, 12));
  put(136, octal(Math.floor(Date.now() / 1000), 12));
  put(148, '        ');
  put(156, type);
  put(257, 'ustar\u000000');
  put(345, prefix);
  let sum = 0;
  for (const b of h) sum += b;
  put(148, sum.toString(8).padStart(6, '0') + '\0 ');
  return h;
}

const padding = (size: number) => (BLOCK - (size % BLOCK)) % BLOCK;

/**
 * Makes a tar archive. The paths are relative.
 * The archive has an entry for each folder, so the folders get the same owner as the files (uid 1000).
 */
export function packTar(files: FileBundle, mode = 0o644): Uint8Array {
  const parts: Uint8Array[] = [];
  const folders = new Set<string>();
  for (const [path, content] of Object.entries(files)) {
    const clean = path.replace(/^\/+/, '');
    const segments = clean.split('/');
    if (segments.includes('..')) throw new Error(`The path must not contain "..": ${path}`);
    for (let i = 1; i < segments.length; i++) {
      const folder = `${segments.slice(0, i).join('/')}/`;
      if (folders.has(folder)) continue;
      folders.add(folder);
      parts.push(header(folder, 0, 0o755, '5'));
    }
    parts.push(header(clean, content.length, mode, '0'), content, new Uint8Array(padding(content.length)));
  }
  parts.push(new Uint8Array(BLOCK * 2));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function text(h: Uint8Array, offset: number, length: number): string {
  const slice = h.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return dec.decode(end === -1 ? slice : slice.subarray(0, end));
}

function parsePax(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < data.length) {
    const space = data.indexOf(0x20, i);
    if (space === -1) break;
    const len = Number(dec.decode(data.subarray(i, space)));
    if (!len) break;
    const record = dec.decode(data.subarray(space + 1, i + len - 1));
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

/** Reads the regular files of a tar archive. Folders and links are skipped. */
export function unpackTar(data: Uint8Array): FileBundle {
  const files: FileBundle = {};
  let offset = 0;
  let pax: Record<string, string> = {};
  while (offset + BLOCK <= data.length) {
    const h = data.subarray(offset, offset + BLOCK);
    if (h.every((b) => b === 0)) break;
    const size = parseInt(text(h, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] ?? 0);
    const prefix = text(h, 345, 155);
    const name = text(h, 0, 100);
    const body = data.subarray(offset + BLOCK, offset + BLOCK + size);
    offset += BLOCK + size + padding(size);

    if (type === 'x') {
      pax = parsePax(body);
      continue;
    }
    if (type === 'g') continue;
    const path = pax.path ?? (prefix ? `${prefix}/${name}` : name);
    pax = {};
    if (type === '0' || type === '\0') files[path] = new Uint8Array(body);
  }
  return files;
}
