import { preflight } from './startup/preflight';

const result = await preflight(process.env);
for (const line of result.lines) console.log(line);
console.log(result.ok ? 'Preflight passed.' : 'Preflight failed.');
process.exit(result.ok ? 0 : 1);
