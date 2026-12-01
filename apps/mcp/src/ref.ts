export type TaskRef =
  | { form: 'id'; id: number }
  | { form: 'issue'; repo: string; issueNumber: number }
  | { form: 'pr'; repo: string; prNumber: number }
  | { form: 'key'; key: string };

export const REF_FORMS =
  'a task id, a dashboard URL (<host>/tasks/<id>), owner/repo#42, a GitHub PR URL, or an issue key such as PROJ-123';

export function parseRef(input: string): TaskRef | null {
  const text = input.trim();
  if (/^\d+$/.test(text)) return { form: 'id', id: Number(text) };
  const pr = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?(?:[?#].*)?$/.exec(text);
  if (pr) return { form: 'pr', repo: pr[1] as string, prNumber: Number(pr[2]) };
  const dash = /^https?:\/\/[^/\s]+\/tasks\/(\d+)\/?(?:[?#].*)?$/.exec(text);
  if (dash) return { form: 'id', id: Number(dash[1]) };
  const issue = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(text);
  if (issue) return { form: 'issue', repo: issue[1] as string, issueNumber: Number(issue[2]) };
  if (/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(text) && /[A-Za-z]/.test(text)) return { form: 'key', key: text };
  return null;
}
