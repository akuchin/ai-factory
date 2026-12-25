import type { TrackerKind } from '@ai-factory/shared';
import type { ImageFailure } from '../images/issue-images';

export type ImageExtension = 'png' | 'jpg' | 'gif' | 'webp';

export type Downloaded = { bytes: Uint8Array; extension: ImageExtension } | { reason: ImageFailure };

const MAX_REDIRECTS = 3;
const GITHUB_ASSET_BUCKET = 'github-production-user-asset-6210df.s3.amazonaws.com';
const GITHUB_ASSET_PATH = '/user-attachments/assets/';
const JIRA_MEDIA_HOST = 'api.media.atlassian.com';

function httpsUrl(value: string, base?: URL): URL | null {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return null;
  }
  return url.protocol === 'https:' && !url.port && !url.username && !url.password ? url : null;
}

function permitted(url: URL, tracker: TrackerKind, redirected: boolean): boolean {
  if (tracker === 'jira') return url.hostname === JIRA_MEDIA_HOST;
  if (url.hostname === 'github.com') return url.pathname.startsWith(GITHUB_ASSET_PATH);
  if (url.hostname.endsWith('.githubusercontent.com')) return true;
  return redirected && url.hostname === GITHUB_ASSET_BUCKET;
}

export function isGitHubImageSource(source: string): boolean {
  const url = httpsUrl(source);
  if (!url || !permitted(url, 'github', false)) return false;
  return url.hostname !== 'github.com' || /^\/user-attachments\/assets\/[0-9a-f-]{36}$/i.test(url.pathname);
}

export function isJiraMediaLocation(location: URL): boolean {
  return httpsUrl(location.href) !== null && permitted(location, 'jira', false);
}

function startsWith(bytes: Uint8Array, signature: number[], at = 0): boolean {
  return signature.every((b, i) => bytes[at + i] === b);
}

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

export function imageExtension(bytes: Uint8Array): ImageExtension | null {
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
  return new Uint8Array(Buffer.concat(chunks));
}

export async function downloadImage(
  link: string,
  tracker: TrackerKind,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Downloaded> {
  let url = httpsUrl(link);
  if (!url || !permitted(url, tracker, false)) return { reason: 'download failed' };
  try {
    for (let redirects = 0; ; redirects++) {
      const res = await fetch(url, { redirect: 'manual', signal });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel();
        const location = res.headers.get('location');
        if (!location || redirects === MAX_REDIRECTS) return { reason: 'download failed' };
        const next: URL | null = httpsUrl(location, url);
        if (!next || !permitted(next, tracker, true)) return { reason: 'host not permitted after a redirect' };
        url = next;
        continue;
      }
      if (res.status !== 200) {
        await res.body?.cancel();
        return { reason: res.status === 404 ? 'not found' : 'download failed' };
      }
      const bytes = await readUpTo(res.body, maxBytes);
      if (!bytes) return { reason: 'image too large' };
      const extension = imageExtension(bytes);
      return extension ? { bytes, extension } : { reason: 'type not permitted' };
    }
  } catch {
    return { reason: signal.aborted ? 'time limit' : 'download failed' };
  }
}
