import { runProcess } from '../process';

export async function validateBaseBranch(
  value: unknown,
  source: string,
): Promise<{ branch: string | null; error?: string }> {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return { branch: null };
  if (typeof value !== 'string')
    return { branch: null, error: `${source} must be a text value that names a valid Git branch.` };
  const branch = value.trim();
  if (!branch || branch.includes('@{') || branch.includes('\0')) {
    return { branch: null, error: `${source} must name a valid Git branch.` };
  }
  const result = await runProcess('git', ['check-ref-format', '--branch', branch]);
  if (result.exitCode !== 0) return { branch: null, error: `${source} must name a valid Git branch.` };
  return { branch };
}

export async function issueBase(body: string, prefix: string): Promise<{ branch: string | null; error?: string }> {
  const key = prefix.toUpperCase();
  const lines = body
    .split(/\r\n?|\n/)
    .map((line) => (prefix === prefix.trimStart() ? line.trimStart() : line))
    .filter((line) => line.slice(0, prefix.length).toUpperCase() === key);
  if (lines.length > 1) return { branch: null, error: `Use only one "${prefix}" line in the issue description.` };
  const line = lines[0];
  if (!line) return { branch: null };
  const branch = line.slice(prefix.length).trim();
  if (!branch) return { branch: null, error: `Specify a branch after "${prefix}" on the same line.` };
  return validateBaseBranch(branch, `The branch after "${prefix}"`);
}
