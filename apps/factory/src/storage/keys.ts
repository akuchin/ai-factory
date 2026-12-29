import { SCREENSHOT_FILE } from '../files/screenshot-files';

export const runLogKey = (taskId: number, runId: string) => `runs/${taskId}/${runId}.jsonl`;

export const oldRunLogKey = (taskId: number, runId: string) => `${taskId}/${runId}.jsonl`;

export const SCREENSHOTS_PREFIX = 'screenshots/';

export const screenshotPrefix = (taskId: number) => `${SCREENSHOTS_PREFIX}${taskId}/`;

export const screenshotKey = (taskId: number, file: string) => `${screenshotPrefix(taskId)}${file}`;

export function screenshotTaskId(key: string): number | null {
  const [root, id, file, ...rest] = key.split('/');
  if (`${root}/` !== SCREENSHOTS_PREFIX || rest.length || !/^[1-9]\d*$/.test(id ?? '')) return null;
  return SCREENSHOT_FILE.test(file ?? '') ? Number(id) : null;
}

export const branchBundleKey = (repo: string, branch: string, sha: string) =>
  `branches/${repo}/${branch}/${sha}.bundle`;
