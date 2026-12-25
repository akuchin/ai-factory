/**
 * The runner settings of the gate tests. .ai-factory/check.sh uses this file. It does not use a config of the branch.
 * This file imports nothing: the gate tests must not depend on a package outside node_modules of apps/factory.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const modules = join(repo, 'apps', 'factory', 'node_modules');

export default {
  root: repo,
  // The gate files are outside apps/factory. Their packages come from apps/factory.
  resolve: { alias: [{ find: /^(vitest|@temporalio\/[a-z-]+|@ai-factory\/[a-z-]+|@electric-sql\/[a-z-]+)$/, replacement: `${modules}/$1` }] },
  test: {
    include: ['.ai-factory/gates/*.gate.ts'],
    exclude: [],
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 180_000,
    allowOnly: false,
    passWithNoTests: false,
  },
};
