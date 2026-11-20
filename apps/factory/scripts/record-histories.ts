import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { historyToJSON } from '@temporalio/common/lib/proto-utils';
import { recordScenario, type Scenario } from '../test/replay/harness';

const scenarioDir = fileURLToPath(new URL('../test/replay/scenarios/', import.meta.url));
const historyDir = fileURLToPath(new URL('../test/histories/', import.meta.url));

const files = readdirSync(scenarioDir)
  .filter((f) => f.endsWith('.ts'))
  .sort();
const known = files.map((f) => f.replace(/\.ts$/, ''));
const wanted = process.argv.slice(2);
const unknown = wanted.filter((n) => !known.includes(n));
if (unknown.length > 0) {
  console.error(`Unknown scenario: ${unknown.join(', ')}. Known scenarios: ${known.join(', ')}`);
  process.exit(1);
}

const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
mkdirSync(historyDir, { recursive: true });

for (const file of files) {
  const base = file.replace(/\.ts$/, '');
  if (wanted.length > 0 && !wanted.includes(base)) continue;
  const scenario = (await import(`${scenarioDir}${file}`)).default as Scenario;
  for (const { name, history } of await recordScenario(scenario)) {
    const path = `${historyDir}${name}.${commit}.json`;
    writeFileSync(path, `${historyToJSON(history)}\n`);
    console.log(path);
  }
}
