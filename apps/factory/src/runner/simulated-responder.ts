import { parseSimScript, simOutcome } from '../agent/sim-script';

interface SimulatedOutput {
  stdout: string[];
  exitCode: number;
  durationMs: number;
}

export type SimulatedResponder = (
  cmd: string[],
  ws: { files: ReadonlyMap<string, Uint8Array>; env: Record<string, string> },
) => SimulatedOutput;

const dec = new TextDecoder();

const failedCheckLines = () => [
  '> Task :test',
  'ParserTest > unicodeInput() FAILED',
  '    expected: <[é]> but was: <[]>',
  '1 test failed',
  'BUILD FAILED in 7s',
];

export function simulatedCheck(issueBody: string, round: number): { exitCode: number; stdout: string[] } {
  const parsed = parseSimScript(issueBody);
  if (parsed.ok && simOutcome(parsed.script, 'check', round) === 'fail') {
    return { exitCode: 1, stdout: failedCheckLines() };
  }
  return { exitCode: 0, stdout: ['> Task :test', '15 tests completed', 'BUILD SUCCESSFUL in 6s'] };
}

const PREPARE_FAIL = 'sim-env:prepare-fail';
const CHECK_FAIL = 'sim-env:check-fail';

const hasMarker = (file: Uint8Array | undefined, marker: string) => !!file && dec.decode(file).includes(marker);

export const defaultResponder: SimulatedResponder = (cmd, ws) => {
  const line = cmd.join(' ');
  if (line.includes('/work/in/prepare-run.sh') && hasMarker(ws.files.get('in/prepare.sh'), PREPARE_FAIL)) {
    return {
      exitCode: 2,
      stdout: ['+ pnpm install', 'sh: 3: pnpm: command not found'],
      durationMs: 400,
    };
  }
  if (line.includes('/work/check/check.sh') && hasMarker(ws.files.get('check/check.sh'), CHECK_FAIL)) {
    return { exitCode: 1, stdout: failedCheckLines(), durationMs: 1500 };
  }
  if (line.includes('/work/check/check.sh') && ws.files.has('check/check.sh')) {
    const issue = ws.files.get('input/issue.md');
    const round = Number(ws.env.FACTORY_ROUND ?? 0);
    return { ...simulatedCheck(issue ? dec.decode(issue) : '', round), durationMs: 1500 };
  }
  const file = cmd[0] === 'sim-exec' ? ws.files.get(cmd[1] ?? '') : undefined;
  if (file) return JSON.parse(dec.decode(file)) as SimulatedOutput;
  return { stdout: [`$ ${cmd.join(' ')}`], exitCode: 0, durationMs: 200 };
};
