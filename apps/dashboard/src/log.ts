import type { RunEvent } from '@ai-factory/shared';
import { cost, duration, tokens } from './format';

export const MAX_LOG_EVENTS = 5000;

export function appendEvent(list: RunEvent[], ev: RunEvent, max = MAX_LOG_EVENTS): number {
  const last = list[list.length - 1];
  if (last && ev.seq <= last.seq) return 0;
  list.push(ev);
  const drop = Math.max(0, list.length - max);
  if (drop) list.splice(0, drop);
  return drop;
}

const cacheWrite = (n: number | undefined) => (n === undefined ? '' : ` (cache write ${tokens(n)})`);

export function eventText(e: RunEvent): string {
  const subagent = 'parentCallId' in e && e.parentCallId ? '[subagent] ' : '';
  return `${subagent}${bodyText(e)}`;
}

function bodyText(e: RunEvent): string {
  switch (e.type) {
    case 'run.started':
      return `Run started: step ${e.step} (${e.role}), agent ${e.agent}${
        e.modelTier ? `, model ${e.model ?? 'default'} (${e.modelTier})` : ''
      }, runner ${e.runner}, round ${e.round}, attempt ${e.attempt}`;
    case 'log':
      return e.text;
    case 'message':
      return e.text;
    case 'tool.call':
      return `${e.name}  ${e.input}`;
    case 'tool.result':
      return `${e.ok ? '✓' : '✗'} ${e.name}: ${e.output}`;
    case 'usage':
      return (
        `tokens in ${tokens(e.usage.inputTokens)}${cacheWrite(e.usage.cacheWriteTokens)} · out ${tokens(e.usage.outputTokens)} · ` +
        `cache ${tokens(e.usage.cacheReadTokens)} · ${cost(e.usage.costUsd)}`
      );
    case 'artifact':
      return `artifact ${e.name} (${e.bytes} bytes)`;
    case 'finding':
      return (
        `[${e.finding.severity}] ${e.finding.title}` +
        (e.finding.file ? ` — ${e.finding.file}:${e.finding.line ?? ''}` : '') +
        (e.finding.detail ? `\n${e.finding.detail}` : '')
      );
    case 'run.finished':
      return (
        `Run finished: ${e.outcome} in ${duration(e.durationMs)} · ${cost(e.usage.costUsd)}` +
        (e.error ? ` — ${e.error}` : '')
      );
  }
}
