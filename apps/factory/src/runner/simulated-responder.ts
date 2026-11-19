import { parseSimScript, simOutcome } from '../agent/sim-script';

export interface SimulatedOutput {
  stdout: string[];
  exitCode: number;
  durationMs: number;
}

export type SimulatedResponder = (
  cmd: string[],
  ws: { files: ReadonlyMap<string, Uint8Array>; env: Record<string, string> },
) => SimulatedOutput;

const dec = new TextDecoder();

export function simulatedCheck(issueBody: string, round: number): { exitCode: number; stdout: string[] } {
  // A bad script gives the default: the agent step shows the error.
  const parsed = parseSimScript(issueBody);
  if (parsed.ok && simOutcome(parsed.script, 'check', round) === 'fail') {
    return {
      exitCode: 1,
      stdout: [
        '> Task :test',
        'ParserTest > unicodeInput() FAILED',
        '    expected: <[é]> but was: <[]>',
        '1 test failed',
        'BUILD FAILED in 7s',
      ],
    };
  }
  return { exitCode: 0, stdout: ['> Task :test', '15 tests completed', 'BUILD SUCCESSFUL in 6s'] };
}

/**
 * `['sim-exec', path]` is the way of the simulated agent to give the output of a command:
 * path is a JSON file in the workspace with the fields of SimulatedOutput.
 */
export const defaultResponder: SimulatedResponder = (cmd, ws) => {
  if (cmd.join(' ').includes('/work/check/check.sh') && ws.files.has('check/check.sh')) {
    const issue = ws.files.get('input/issue.md');
    const round = Number(ws.env.FACTORY_ROUND ?? 0);
    return { ...simulatedCheck(issue ? dec.decode(issue) : '', round), durationMs: 1500 };
  }
  const file = cmd[0] === 'sim-exec' ? ws.files.get(cmd[1] ?? '') : undefined;
  if (file) return JSON.parse(dec.decode(file)) as SimulatedOutput;
  return { stdout: [`$ ${cmd.join(' ')}`], exitCode: 0, durationMs: 200 };
};
