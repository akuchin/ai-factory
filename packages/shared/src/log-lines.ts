import type { RunEvent, Usage } from './events';

const MAX_LINE = 500;
export const MAX_FULL_LOG_CHARS = 100_000;

const joinLines = (text: string) =>
  text.includes('\n')
    ? text
        .split('\n')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .join(' ⏎ ')
    : text;

const firstLine = (text: string) => text.split('\n', 1)[0] ?? '';

function shortText(e: RunEvent): string | null {
  switch (e.type) {
    case 'log':
      return `[${e.level}] ${e.text}`;
    case 'message':
      return `${e.role}: ${e.text}`;
    case 'tool.call':
      return `tool ${e.name}`;
    case 'tool.result':
      return `result ${e.name}${e.ok ? '' : ' (failed)'}: ${firstLine(e.output)}`;
    case 'finding':
      return `finding [${e.finding.severity}] ${e.finding.title}`;
    case 'run.finished':
      return `run finished: ${e.outcome}${e.error ? `: ${e.error}` : ''}`;
    default:
      return null;
  }
}

export function eventLine(e: RunEvent): string | null {
  const text = shortText(e);
  if (text === null) return null;
  const line = joinLines(text);
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
}

function tokensText(u: Usage): string {
  const write = u.cacheWriteTokens === undefined ? '' : ` (with cache write ${u.cacheWriteTokens})`;
  return `tokens: input ${u.inputTokens}${write}, cache read ${u.cacheReadTokens}, output ${u.outputTokens}`;
}

const subagentMark = (parentCallId: string | undefined) => (parentCallId ? '[subagent] ' : '');

export function fullEventText(e: RunEvent): string | null {
  switch (e.type) {
    case 'message':
      return `${subagentMark(e.parentCallId)}${shortText(e)}`;
    case 'tool.call': {
      const input = e.input === '' || e.input === '{}' ? '' : `: ${e.input}`;
      return `${subagentMark(e.parentCallId)}tool ${e.name}${input}`;
    }
    case 'tool.result': {
      const size = e.outputChars === undefined ? '' : ` (${e.outputChars} chars)`;
      return `${subagentMark(e.parentCallId)}result ${e.name}${e.ok ? '' : ' (failed)'}${size}: ${e.output}`;
    }
    case 'run.finished':
      return `run finished: ${e.outcome} (${tokensText(e.usage)})${e.error ? `: ${e.error}` : ''}`;
    default:
      return shortText(e);
  }
}

function newestWithin(lines: string[], maxChars: number): string[] {
  let start = lines.length;
  let chars = -1;
  while (start > 0) {
    chars += (lines[start - 1] as string).length + 1;
    if (chars > maxChars && start < lines.length) break;
    start--;
  }
  return lines.slice(start);
}

export interface SelectedLog {
  lines: string[];
  omitted?: number;
}

export function selectLog(events: RunEvent[], opts: { tail: number; grep?: string; full?: boolean }): SelectedLog {
  const needle = opts.grep?.toLowerCase();
  const lines = events.map(opts.full ? fullEventText : eventLine).filter((l): l is string => l !== null);
  const matching = needle ? lines.filter((l) => l.toLowerCase().includes(needle)) : lines;
  const tail = matching.slice(-opts.tail);
  if (!opts.full) return { lines: tail };
  const kept = newestWithin(tail, MAX_FULL_LOG_CHARS);
  return { lines: kept, omitted: tail.length - kept.length };
}
