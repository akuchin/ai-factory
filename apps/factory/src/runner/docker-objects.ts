import { type DockerCli, stdoutRows, stdoutText } from './docker-cli';

const LABEL = 'ai-factory.run';
export const TASK_LABEL = 'ai-factory.task';
const SIDE_CONTAINERS = ['-docker', '-tools'];

export const runLabel = (runId: string): string[] => ['--label', `${LABEL}=${runId}`];

const runFilter = (runId: string): string => `label=${LABEL}=${runId}`;

export async function findRunContainer(cli: DockerCli, runId: string): Promise<{ id: string; state: string } | null> {
  const out = await cli.must([
    'ps',
    '--all',
    '--filter',
    runFilter(runId),
    '--format',
    '{{.ID}}\t{{.Names}}\t{{.State}}',
  ]);
  const row = (stdoutRows(out) as [string, string, string][]).find(
    ([, name]) => !SIDE_CONTAINERS.some((suffix) => name.endsWith(suffix)),
  );
  return row ? { id: row[0], state: row[2] } : null;
}

function bounded(cli: DockerCli, signal: AbortSignal | undefined): Pick<DockerCli, 'call' | 'must'> {
  if (!signal) return cli;
  const run = async <T>(command: () => Promise<T>): Promise<T> => {
    try {
      const result = await command();
      if (!signal.aborted) return result;
    } catch (err) {
      if (!signal.aborted) throw err;
    }
    throw new Error('The removal did not end in its time limit.');
  };
  return {
    call: (args, opts) => run(() => cli.call(args, { ...opts, signal })),
    must: (args, opts) => run(() => cli.must(args, { ...opts, signal })),
  };
}

export async function removeRun(docker: DockerCli, runId: string, signal?: AbortSignal): Promise<void> {
  const cli = bounded(docker, signal);
  const filter = runFilter(runId);
  const out = await cli.must(['ps', '--all', '--filter', filter, '--format', '{{.ID}}\t{{.Networks}}']);
  const rows = stdoutRows(out) as [string, string?][];
  const ids = rows.map(([id]) => id);
  if (ids.length) {
    const r = await cli.call(['rm', '--force', '--volumes', ...ids]);
    if (r.exitCode !== 0 && !/No such container/i.test(r.stderr))
      throw new Error(`docker rm failed: ${r.stderr.trim()}`);
  }
  const onOwnNetwork = rows.some(([, nets]) =>
    (nets ?? '').split(',').some((n) => n.trim() !== '' && n.trim() !== 'bridge'),
  );
  if (!ids.length || onOwnNetwork) await removeLabeled(cli, 'network', filter, /No such network|not found/i);
  await removeLabeled(cli, 'volume', filter, /No such volume|not found/i);
}

async function removeLabeled(
  cli: Pick<DockerCli, 'call' | 'must'>,
  kind: 'network' | 'volume',
  filter: string,
  missing: RegExp,
): Promise<void> {
  const names = stdoutText(await cli.must([kind, 'ls', '--quiet', '--filter', filter]))
    .split('\n')
    .filter(Boolean);
  if (!names.length) return;
  const r = await cli.call([kind, 'rm', ...names]);
  if (r.exitCode !== 0 && !missing.test(r.stderr)) throw new Error(`docker ${kind} rm failed: ${r.stderr.trim()}`);
}

export async function listLabeledRuns(cli: DockerCli, having = LABEL): Promise<{ id: string; runId: string }[]> {
  const rows = async (command: string[], idField: string) => {
    const format = `{{.${idField}}}\t{{.Label "${LABEL}"}}`;
    const out = await cli.must([...command, '--filter', `label=${having}`, '--format', format]);
    return (stdoutRows(out) as [string, string][]).map(([id, runId]) => ({ id, runId }));
  };
  const containers = await rows(['ps', '--all'], 'ID');
  const networks = await rows(['network', 'ls'], 'Name');
  const volumes = await rows(['volume', 'ls'], 'Name');
  const seen = new Set(containers.map((c) => c.runId));
  const extra = [...networks, ...volumes].filter(({ runId }) => {
    if (seen.has(runId)) return false;
    seen.add(runId);
    return true;
  });
  return [...containers, ...extra];
}
