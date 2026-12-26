import type { Emit, TrackerKind } from '@ai-factory/shared';
import type { RepoConfig } from '../config';
import type { IssueSnapshot } from '../domain/issue';
import { findImages, type FoundImage, type ImageFailure, replaceImages } from '../images/issue-images';
import type { Task } from '../domain/task';
import { type Downloaded, downloadImage, isGitHubImageSource } from '../net/image-download';
import { type ImageLink, JIRA_MEDIA_SCHEME, type Tracker, taskTracker } from '../tracker/tracker';
import type { Deps } from './deps';

const IMAGES_DIR = '/work/in/images';
const MB = 1024 * 1024;

export interface IssueImages {
  issue: IssueSnapshot;
  files: { name: string; content: Uint8Array }[];
  total: number;
  missing: number;
}

async function linksOf(
  tracker: Tracker,
  repo: RepoConfig,
  key: string,
  kind: TrackerKind,
  images: FoundImage[],
  signal: AbortSignal,
): Promise<Map<string, ImageLink>> {
  const aborted = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  try {
    return await Promise.race([tracker.imageLinks(repo, key, images, signal), aborted]);
  } catch {
    const reason: ImageFailure = signal.aborted ? 'time limit' : 'download failed';
    const ofTracker = (source: string) =>
      kind === 'jira' ? source.startsWith(JIRA_MEDIA_SCHEME) : isGitHubImageSource(source);
    return new Map(images.filter((i) => ofTracker(i.source)).map((i) => [i.source, { reason }]));
  }
}

export async function attachIssueImages(
  deps: Pick<Deps, 'config' | 'tracker'>,
  repo: RepoConfig,
  task: Task,
  issue: IssueSnapshot,
  emit: Emit,
  runSignal: AbortSignal,
): Promise<IssueImages> {
  const unchanged: IssueImages = { issue, files: [], total: 0, missing: 0 };
  const limits = deps.config.issueImages;
  const texts = [issue.body, ...issue.comments.map((c) => c.body)].map((text, i) => ({
    text,
    place: i === 0 ? 'the issue text' : `comment ${i}`,
    images: findImages(text),
  }));
  const images = texts.flatMap((t) => t.images);
  if (!images.length || limits.maxCount === 0) return unchanged;

  const kind: TrackerKind = repo.jira ? 'jira' : 'github';
  const timeLimit = new AbortController();
  const timer = setTimeout(() => timeLimit.abort(), limits.maxSeconds * 1000);
  const signal = AbortSignal.any([runSignal, timeLimit.signal]);
  const results = new Map<string, { path: string } | { reason: ImageFailure }>();
  const files: IssueImages['files'] = [];
  try {
    const links = await linksOf(taskTracker(deps.tracker, task), repo, task.issueKey, kind, images, signal);
    runSignal.throwIfAborted();
    let totalBytes = 0;
    let position = 0;
    for (const { place, images: found } of texts) {
      for (const [index, { source }] of found.entries()) {
        const link = links.get(source);
        if (!link || results.has(source)) continue;
        position++;
        const rest = limits.maxTotalMb * MB - totalBytes;
        const maxBytes = limits.maxImageMb * MB;
        const fetchOne = async (): Promise<Downloaded> => {
          if (position > limits.maxCount) return { reason: 'too many images' };
          if ('reason' in link) return link;
          if (signal.aborted) return { reason: 'time limit' };
          return downloadImage(link.url, kind, Math.min(maxBytes, rest), signal);
        };
        const downloaded = await fetchOne();
        runSignal.throwIfAborted();
        if ('reason' in downloaded) {
          const reason =
            downloaded.reason === 'image too large' && rest < maxBytes ? 'total size limit' : downloaded.reason;
          results.set(source, { reason });
          emit('factory', {
            type: 'log',
            level: 'warn',
            text: `Image ${index + 1} of ${place} is not available: ${reason}.`,
          });
          continue;
        }
        totalBytes += downloaded.bytes.length;
        const name = `${files.length + 1}.${downloaded.extension}`;
        files.push({ name, content: downloaded.bytes });
        results.set(source, { path: `${IMAGES_DIR}/${name}` });
      }
    }
  } finally {
    clearTimeout(timer);
  }

  const [body = '', ...comments] = texts.map((t) =>
    replaceImages(
      t.text,
      t.images.flatMap((image) => {
        const result = results.get(image.source);
        return result ? [{ image, result }] : [];
      }),
    ),
  );
  return {
    issue: { ...issue, body, comments: issue.comments.map((c, i) => ({ ...c, body: comments[i] ?? c.body })) },
    files,
    total: results.size,
    missing: results.size - files.length,
  };
}
