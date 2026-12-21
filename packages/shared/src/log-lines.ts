import type { RunEvent } from './events';

const MAX_LINE = 500;

const joinLines = (text: string) =>
  text.includes('\n')
    ? text
        .split('\n')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .join(' ⏎ ')
    : text;

const firstLine = (text: string) => text.split('\n', 1)[0] ?? '';

export function eventLine(e: RunEvent): string | null {
  const text = (() => {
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
  })();
  if (text === null) return null;
  const line = joinLines(text);
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
}

export function selectLines(events: RunEvent[], opts: { tail: number; grep?: string }): string[] {
  const needle = opts.grep?.toLowerCase();
  const lines = events.map(eventLine).filter((l): l is string => l !== null);
  const matching = needle ? lines.filter((l) => l.toLowerCase().includes(needle)) : lines;
  return matching.slice(-opts.tail);
}
