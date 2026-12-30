import { createHash } from 'node:crypto';
import type { Emit, PipelineStep } from '@ai-factory/shared';
import type { FoundAttachment } from '../attachments/issue-attachments';
import type { AgentResult } from '../agent/types';
import type { RepoSettings } from '../config/repo-settings';
import { assetsBranchFor } from '../domain/branches';
import {
  inScreenshots,
  localPath,
  referencesIn,
  replaceImages,
  SCREENSHOT_MARK,
  type ScreenshotReason,
  screenshotName,
  storedFile,
  storedFiles,
  type StoredResult,
  storedSource,
  withoutLocalDefinitions,
  withResults,
  writtenImage,
  writtenMark,
} from '../attachments/screenshot-refs';
import { RunLogWriter } from '../events/run-log-writer';
import { imageExtension } from '../files/image-type';
import { contentTypeOf, extensionOf, SCREENSHOT_FILE } from '../files/screenshot-files';
import { screenshotKey } from '../storage/keys';
import { errorMessage, httpStatus, log } from '../util';
import { dec, type Deps } from './deps';

const EVIDENCE_MAX = 20_000;
const UPLOAD_LIMIT_MS = 5 * 60_000;
const WARNING_LIMIT_MS = 5000;

function cutEvidence(text: string): string {
  if (text.length <= EVIDENCE_MAX) return text;
  const cut = referencesIn(text)
    .filter((a) => localPath(a.source) !== null && a.start < EVIDENCE_MAX && a.end > EVIDENCE_MAX)
    .reduce((at, a) => Math.min(at, a.start), EVIDENCE_MAX);
  return `${text.slice(0, cut)}\n\n(The factory cut the evidence at ${EVIDENCE_MAX} characters.)`;
}

export async function keepEvidence(
  { config, redactor, objects }: Deps,
  o: { taskId: number; result: AgentResult; role: PipelineStep['role']; emit: Emit },
): Promise<string | undefined> {
  const file = o.role === 'code' || o.role === 'qa' ? o.result.outputs['out/evidence.md'] : undefined;
  if (!file) return undefined;
  const text = cutEvidence(redactor.redact(dec.decode(file)));
  const found = referencesIn(text);
  const { maxCount, maxFileMb } = config.screenshots;
  const kept = new Set<string>();
  const byPath = new Map<string, string>();
  const written = new Map<FoundAttachment, string>();
  const redact = (t: string) => redactor.redact(t);

  const keep = async (path: string): Promise<{ file: string } | { reason: ScreenshotReason }> => {
    if (maxCount === 0) return { reason: 'screenshots are off' };
    if (!inScreenshots(path)) return { reason: 'path not permitted' };
    const bytes = o.result.outputs[`out/${path}`];
    if (!bytes) return { reason: 'not found' };
    const extension = imageExtension(bytes);
    if (!extension || extension === 'gif') return { reason: 'wrong type' };
    if (bytes.length > maxFileMb * 1024 * 1024) return { reason: 'file too large' };
    const name = `${createHash('sha256').update(bytes).digest('hex')}.${extension}`;
    if (kept.has(name)) return { file: name };
    if (kept.size >= maxCount) return { reason: 'too many screenshots' };
    try {
      await objects.put(screenshotKey(o.taskId, name), bytes, contentTypeOf(name));
    } catch (err) {
      log('screenshots', `task ${o.taskId}: cannot write a screenshot: ${errorMessage(err)}`);
      return { reason: 'cannot be saved' };
    }
    kept.add(name);
    return { file: name };
  };

  for (const a of found) {
    const path = a.kind === 'image' ? localPath(a.source) : null;
    if (path === null) continue;
    const r = await keep(path);
    if ('file' in r) {
      byPath.set(path, r.file);
      written.set(a, writtenImage(text, a, storedSource(r.file), redact));
    } else {
      written.set(a, writtenMark(text, a, r.reason, redact));
      const warning = `Screenshot not available: ${screenshotName(a, redact)}: ${r.reason}`;
      o.emit('factory', { type: 'log', level: 'warn', text: warning });
    }
  }
  const replaced = replaceImages(
    text,
    found,
    (a) => written.get(a) ?? null,
    (a) => {
      const path = localPath(a.source);
      if (path === null || !inScreenshots(path)) return null;
      const target = byPath.get(path);
      return target ? `[${a.altText}](${storedSource(target)})` : a.altText;
    },
  );
  return withoutLocalDefinitions(replaced);
}

const abortable = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });

async function appendRunWarning({ store, redactor }: Deps, taskId: number, runId: string, text: string) {
  log('screenshots', `task ${taskId}: ${text}`);
  let writer: RunLogWriter | undefined;
  const append = async () => {
    const position = await store.runLogs.position(runId);
    if (!position) return;
    writer = new RunLogWriter(store.runLogs, { taskId, runId, redactor, seq: position.lastSeq });
    writer.emit('factory', { type: 'log', level: 'warn', text });
    await writer.flush();
  };
  try {
    await abortable(append(), AbortSignal.timeout(WARNING_LIMIT_MS));
  } catch (err) {
    log('screenshots', `task ${taskId}: cannot add the warning to the run log: ${errorMessage(err)}`);
  } finally {
    writer?.abandon();
  }
}

export interface PublishedEvidence {
  text: string;
  shots: string[];
}

export const failedShotsNote = (failed: number) => (failed ? ` Screenshots not uploaded: ${failed}.` : '');

export function screenshotUploader(deps: Deps, repo: RepoSettings, branchPrefix: string, limitMs = UPLOAD_LIMIT_MS) {
  const { store, codeHost, redactor, objects } = deps;
  const signal = AbortSignal.timeout(limitMs);
  const results = new Map<string, StoredResult>();
  let useBranch = false;

  const send = async (file: string, bytes: Uint8Array): Promise<string> => {
    if (!useBranch) {
      try {
        const extension = extensionOf(file);
        return await codeHost.uploadAttachment(repo, {
          name: `screenshot.${extension}`,
          contentType: contentTypeOf(file),
          bytes,
          signal,
        });
      } catch (err) {
        const status = httpStatus(err);
        if (status === undefined || status === null || status < 400 || status >= 500 || status === 429) throw err;
        log('screenshots', `${repo.repo}: GitHub refused the attachment (${status}). The factory uses a branch.`);
        useBranch = true;
      }
    }
    return codeHost.commitAsset(repo, { branch: assetsBranchFor(branchPrefix), path: file, bytes, signal });
  };

  const upload = async (taskId: number, file: string): Promise<StoredResult> => {
    const sha = file.slice(0, file.indexOf('.'));
    const saved = await store.screenshots.url(repo.repo, sha);
    if (saved) return { url: saved };
    if (!SCREENSHOT_FILE.test(file)) return { reason: 'no longer stored' };
    try {
      const bytes = await abortable(objects.get(screenshotKey(taskId, file)), signal);
      if (!bytes) return { reason: 'no longer stored' };
      if (signal.aborted) return { reason: 'time limit' };
      const url = await abortable(send(file, bytes), signal);
      await store.screenshots.save(repo.repo, sha, url);
      return { url };
    } catch (err) {
      log('screenshots', `task ${taskId}: cannot upload ${file} to ${repo.repo}: ${errorMessage(err)}`);
      return { reason: signal.aborted ? 'time limit' : 'upload failed' };
    }
  };

  let failed = 0;
  return {
    get failed() {
      return failed;
    },
    async publish(run: { taskId: number; runId: string }, text: string): Promise<PublishedEvidence> {
      const redact = (t: string) => redactor.redact(t);
      const found = referencesIn(text);
      for (const file of storedFiles(text)) {
        if (results.has(file)) continue;
        const r = await upload(run.taskId, file);
        results.set(file, r);
        if (!('reason' in r)) continue;
        failed++;
        const first = found.find((x) => storedFile(x.source) === file);
        const name = first ? screenshotName(first, redact) : file;
        await appendRunWarning(deps, run.taskId, run.runId, `Screenshot not available: ${name}: ${r.reason}`);
      }
      const published = withResults(text, results, redact);
      const urls = new Set([...results.values()].flatMap((r) => ('url' in r ? [r.url] : [])));
      return { text: published, shots: shotsOf(published, urls) };
    },
  };
}

function shotsOf(markdown: string, urls: Set<string>): string[] {
  const images = referencesIn(markdown)
    .filter((a) => a.kind === 'image' && urls.has(a.source))
    .map((a) => ({ at: a.start, text: `${screenshotName(a)}\n\n![${a.altText}](${a.source})` }));
  const marks = [...markdown.matchAll(SCREENSHOT_MARK)].map((m) => ({ at: m.index, text: m[0] }));
  return [...images, ...marks].sort((a, b) => a.at - b.at).map((x) => x.text);
}
