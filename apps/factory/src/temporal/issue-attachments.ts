import type { Emit, TrackerKind } from '@ai-factory/shared';
import {
  type AttachmentFailure,
  type AttachmentResult,
  escapeName,
  type FoundAttachment,
  findAttachments,
  outermostRemoved,
  replaceAttachments,
  unavailableMark,
} from '../attachments/issue-attachments';
import type { RepoConfig } from '../config';
import type { IssueSnapshot } from '../domain/issue';
import type { Task } from '../domain/task';
import { downloadAttachment, fileNameOfSource, isGitHubAttachmentSource } from '../net/attachment-download';
import {
  type AttachmentLink,
  type AttachmentLinks,
  type AttachmentOptions,
  JIRA_MEDIA_SCHEME,
  type Tracker,
  taskTracker,
} from '../tracker/tracker';
import type { Deps } from './deps';

const ATTACHMENTS_DIR = '/work/in/attachments';
const MB = 1024 * 1024;

export interface IssueAttachments {
  issue: IssueSnapshot;
  files: { name: string; content: Uint8Array }[];
  unshown: string[];
  total: number;
  missing: number;
}

async function linksOf(
  tracker: Tracker,
  repo: RepoConfig,
  key: string,
  refs: FoundAttachment[],
  signal: AbortSignal,
  options: AttachmentOptions,
): Promise<AttachmentLinks> {
  const aborted = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  try {
    return await Promise.race([tracker.attachmentLinks(repo, key, refs, signal, options), aborted]);
  } catch {
    const reason: AttachmentFailure = signal.aborted ? 'time limit' : 'download failed';
    return {
      links: new Map(refs.map((a) => [a.source, { reason }])),
      unshown: options.unshown ? [{ name: 'the attachment list of the issue', link: { reason } }] : [],
    };
  }
}

export async function attachIssueFiles(
  deps: Pick<Deps, 'config' | 'tracker'>,
  repo: RepoConfig,
  task: Task,
  issue: IssueSnapshot,
  emit: Emit,
  runSignal: AbortSignal,
): Promise<IssueAttachments> {
  const unchanged: IssueAttachments = { issue, files: [], unshown: [], total: 0, missing: 0 };
  const limits = deps.config.issueAttachments;
  if (limits.maxCount === 0) return unchanged;

  const kind: TrackerKind = repo.jira ? 'jira' : 'github';
  const ofTracker = (a: FoundAttachment) =>
    kind === 'jira' ? a.source.startsWith(JIRA_MEDIA_SCHEME) : isGitHubAttachmentSource(a.source, a.kind, repo.repo);
  const texts = [issue.body, ...issue.comments.map((c) => c.body)].map((text, i) => ({
    text,
    place: i === 0 ? 'the issue text' : `comment ${i}`,
    found: outermostRemoved(findAttachments(text).filter(ofTracker)),
  }));
  const refs = texts.flatMap((t) => t.found);
  const askUnshown = kind === 'jira' && task.kind !== 'story';
  if (!refs.length && !askUnshown) return unchanged;

  const timeLimit = new AbortController();
  const timer = setTimeout(() => timeLimit.abort(), limits.maxSeconds * 1000);
  const signal = AbortSignal.any([runSignal, timeLimit.signal]);
  const results = new Map<string, AttachmentResult>();
  const files: IssueAttachments['files'] = [];
  const unshown: string[] = [];
  let position = 0;
  let totalBytes = 0;
  let missing = 0;

  const attach = async (link: AttachmentLink, name: string | undefined, where: string): Promise<AttachmentResult> => {
    position++;
    const rest = limits.maxTotalMb * MB - totalBytes;
    const maxBytes = limits.maxFileMb * MB;
    const fetchOne = async () => {
      if (position > limits.maxCount) return { reason: 'too many attachments' as const };
      if ('reason' in link) return link;
      if (signal.aborted) return { reason: 'time limit' as const };
      return downloadAttachment({
        link: link.url,
        tracker: kind,
        repo: repo.repo,
        name,
        maxBytes: Math.min(maxBytes, rest),
        signal,
      });
    };
    const downloaded = await fetchOne();
    runSignal.throwIfAborted();
    if ('reason' in downloaded) {
      const reason: AttachmentFailure =
        downloaded.reason === 'file too large' && rest < maxBytes ? 'total size limit' : downloaded.reason;
      missing++;
      emit('factory', { type: 'log', level: 'warn', text: `${where} is not available: ${reason}.` });
      return { reason, name };
    }
    totalBytes += downloaded.bytes.length;
    const number = files.length + 1;
    const fileName = downloaded.extension ? `${number}.${downloaded.extension}` : `${number}`;
    files.push({ name: fileName, content: downloaded.bytes });
    return { path: `${ATTACHMENTS_DIR}/${fileName}`, image: downloaded.image, name };
  };

  try {
    const listed = await linksOf(taskTracker(deps.tracker, task), repo, task.issueKey, refs, signal, {
      unshown: askUnshown,
      maxCount: limits.maxCount,
    });
    runSignal.throwIfAborted();
    for (const { place, found } of texts) {
      for (const [index, { source }] of found.entries()) {
        const link = listed.links.get(source);
        if (!link || results.has(source)) continue;
        const name = ('url' in link ? link.name : undefined) ?? fileNameOfSource(source);
        results.set(source, await attach(link, name, `Attachment ${index + 1} of ${place}`));
      }
    }
    for (const [index, { name, link }] of listed.unshown.entries()) {
      const result = await attach(link, name, `Attachment ${index + 1} of the attachment list`);
      unshown.push(
        'path' in result ? `[${escapeName(name)}](${result.path})` : unavailableMark(escapeName(name), result.reason),
      );
    }
  } finally {
    clearTimeout(timer);
  }

  const [body = '', ...comments] = texts.map((t) =>
    replaceAttachments(
      t.text,
      t.found.flatMap((attachment) => {
        const result = results.get(attachment.source);
        return result ? [{ attachment, result }] : [];
      }),
    ),
  );
  return {
    issue: { ...issue, body, comments: issue.comments.map((c, i) => ({ ...c, body: comments[i] ?? c.body })) },
    files,
    unshown,
    total: position,
    missing,
  };
}
