import type { TrackerKind } from '@ai-factory/shared';
import { type AttachmentFailure, type AttachmentKind, NOT_PUBLIC } from '../attachments/issue-attachments';

export type Downloaded = { bytes: Uint8Array; extension: string; image: boolean } | { reason: AttachmentFailure };

const MAX_REDIRECTS = 3;
const GITHUB_ASSET_BUCKET = 'github-production-user-asset-6210df.s3.amazonaws.com';
const GITHUB_ASSET_PATH = /^\/user-attachments\/assets\/[0-9a-f-]{36}$/i;
const GITHUB_FILE_PATH = /^\/user-attachments\/files\/\d+\/[^/]+$/;
const REPO_FILE_PATH = /^\/([^/]+\/[^/]+)\/files\/\d+\/[^/]+$/;
const JIRA_MEDIA_HOST = 'api.media.atlassian.com';
const EXTENSION = /^[a-z0-9]{1,10}$/;

function httpsUrl(value: string, base?: URL): URL | null {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return null;
  }
  return url.protocol === 'https:' && !url.port && !url.username && !url.password ? url : null;
}

function isFilePath(url: URL, repo: string): boolean {
  if (GITHUB_FILE_PATH.test(url.pathname)) return true;
  return REPO_FILE_PATH.exec(url.pathname)?.[1]?.toLowerCase() === repo.toLowerCase();
}

function permitted(url: URL, tracker: TrackerKind, redirected: boolean, repo: string): boolean {
  if (tracker === 'jira') return url.hostname === JIRA_MEDIA_HOST;
  if (url.hostname === 'github.com') return GITHUB_ASSET_PATH.test(url.pathname) || isFilePath(url, repo);
  if (url.hostname.endsWith('.githubusercontent.com')) return true;
  return redirected && url.hostname === GITHUB_ASSET_BUCKET;
}

export function isGitHubAttachmentSource(source: string, kind: AttachmentKind, repo: string): boolean {
  const url = httpsUrl(source);
  if (!url || !permitted(url, 'github', false, repo)) return false;
  return url.hostname === 'github.com' || kind !== 'link';
}

export function isGitHubAssetSource(source: string): boolean {
  const url = httpsUrl(source);
  return url?.hostname === 'github.com' && GITHUB_ASSET_PATH.test(url.pathname);
}

export function isJiraMediaLocation(location: URL): boolean {
  return httpsUrl(location.href) !== null && permitted(location, 'jira', false, '');
}

function lastPart(url: URL): string {
  const part = url.pathname.split('/').at(-1) ?? '';
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function fileNameOfSource(source: string): string | undefined {
  const url = httpsUrl(source);
  if (url?.hostname !== 'github.com' || !/\/files\/\d+\/[^/]+$/.test(url.pathname)) return undefined;
  return lastPart(url);
}

function nameExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  const extension = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  return EXTENSION.test(extension) ? extension : '';
}

function startsWith(bytes: Uint8Array, signature: number[], at = 0): boolean {
  return signature.every((b, i) => bytes[at + i] === b);
}

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

function imageExtension(bytes: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | null {
  if (startsWith(bytes, [0x89, ...ascii('PNG\r\n'), 0x1a, 0x0a])) return 'png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpg';
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'gif';
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'webp';
  return null;
}

async function readUpTo(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

const isLoginPage = (url: URL) => url.hostname === 'github.com' && /^\/login(\/|$)/.test(url.pathname);

export interface DownloadRequest {
  link: string;
  tracker: TrackerKind;
  repo: string;
  name?: string | undefined;
  maxBytes: number;
  signal: AbortSignal;
}

export async function downloadAttachment(request: DownloadRequest): Promise<Downloaded> {
  const { link, tracker, repo, name, maxBytes, signal } = request;
  let url = httpsUrl(link);
  if (!url || !permitted(url, tracker, false, repo)) return { reason: 'download failed' };
  const signedInOnly = tracker === 'github' && url.hostname === 'github.com' && isFilePath(url, repo);
  try {
    for (let redirects = 0; ; redirects++) {
      const res = await fetch(url, { redirect: 'manual', signal });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel();
        const location = res.headers.get('location');
        if (!location || redirects === MAX_REDIRECTS) return { reason: 'download failed' };
        const next: URL | null = httpsUrl(location, url);
        if (next && signedInOnly && isLoginPage(next)) return { reason: NOT_PUBLIC };
        if (!next || !permitted(next, tracker, true, repo)) return { reason: 'host not permitted after a redirect' };
        url = next;
        continue;
      }
      if (res.status !== 200) {
        await res.body?.cancel();
        if (res.status !== 404) return { reason: 'download failed' };
        return { reason: signedInOnly ? NOT_PUBLIC : 'not found' };
      }
      const bytes = await readUpTo(res.body, maxBytes);
      if (!bytes) return { reason: 'file too large' };
      const image = imageExtension(bytes);
      return { bytes, extension: image ?? nameExtension(name ?? lastPart(url)), image: image !== null };
    }
  } catch {
    return { reason: signal.aborted ? 'time limit' : 'download failed' };
  }
}
