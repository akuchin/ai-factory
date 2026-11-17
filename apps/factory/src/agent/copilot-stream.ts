import { type EventBody, type Usage, ZERO_USAGE } from '@ai-factory/shared';
import { clip, describeToolInput, MAX_TOOL_OUTPUT, roundUsd } from './text';
import type { AgentStream, AgentStreamResult } from './types';

export const USD_PER_AI_CREDIT = 0.01;

/** Copilot CLI reports the cost in nano AI credits. */
export function nanoAiuToUsd(nanoAiu: number): number {
  return roundUsd((nanoAiu / 1e9) * USD_PER_AI_CREDIT);
}

/**
 * "copilot --output-format json" writes one JSON object on each line with "type" and "data". The parser ignores the "ephemeral" lines:
 * they are deltas and progress, and the complete lines repeat their content.
 * The live cost comes from "session.usage_checkpoint". The token counts come only from the usage file at the end.
 */
export class CopilotStreamParser implements AgentStream {
  private readonly toolNames = new Map<string, string>();
  private lastText = '';
  private error: string | null = null;
  private nanoAiu = 0;
  result: AgentStreamResult | null = null;
  model: string | null = null;

  usage(): Usage {
    return { ...ZERO_USAGE, costUsd: nanoAiuToUsd(this.nanoAiu) };
  }

  push(line: string): EventBody[] {
    const trimmed = line.trim();
    if (!trimmed) return [];
    let msg: { type?: unknown; data?: Record<string, unknown>; ephemeral?: boolean; exitCode?: unknown };
    try {
      msg = JSON.parse(trimmed) as typeof msg;
    } catch {
      return [{ type: 'log', level: 'info', text: clip(trimmed) }];
    }
    if (msg.ephemeral) return [];
    const data = msg.data ?? {};
    const events: EventBody[] = [];
    switch (msg.type) {
      case 'session.start': {
        this.model = typeof data.selectedModel === 'string' ? data.selectedModel : null;
        events.push({
          type: 'message',
          role: 'system',
          text: `Copilot CLI ${String(data.copilotVersion ?? '')} started. Model: ${this.model ?? 'unknown'}.`,
        });
        break;
      }
      case 'assistant.message': {
        if (typeof data.model === 'string') this.model = data.model;
        const text = typeof data.content === 'string' ? data.content : '';
        if (text.trim()) {
          this.lastText = text;
          events.push({ type: 'message', role: 'assistant', text: clip(text) });
        }
        const requests = Array.isArray(data.toolRequests) ? data.toolRequests : [];
        for (const r of requests as { toolCallId?: string; name?: string; arguments?: unknown }[]) {
          if (!r.toolCallId || !r.name) continue;
          this.toolNames.set(r.toolCallId, r.name);
          events.push({ type: 'tool.call', callId: r.toolCallId, name: r.name, input: describeToolInput(r.arguments) });
        }
        break;
      }
      case 'tool.execution_complete': {
        const callId = typeof data.toolCallId === 'string' ? data.toolCallId : '';
        if (!callId) break;
        const result = (data.result ?? {}) as { content?: unknown };
        const content =
          typeof result.content === 'string' ? result.content : JSON.stringify(data.error ?? result.content ?? '');
        events.push({
          type: 'tool.result',
          callId,
          name: this.toolNames.get(callId) ?? 'tool',
          ok: data.success === true,
          output: clip(content, MAX_TOOL_OUTPUT),
        });
        break;
      }
      case 'session.usage_checkpoint': {
        if (typeof data.totalNanoAiu === 'number') this.nanoAiu = data.totalNanoAiu;
        events.push({ type: 'usage', usage: this.usage() });
        break;
      }
      case 'session.error': {
        this.error = typeof data.message === 'string' ? data.message : JSON.stringify(data);
        events.push({ type: 'log', level: 'error', text: clip(`Copilot CLI: ${this.error}`) });
        break;
      }
      case 'session.warning': {
        events.push({
          type: 'log',
          level: 'warn',
          text: clip(`Copilot CLI: ${String(data.message ?? JSON.stringify(data))}`),
        });
        break;
      }
      case 'result': {
        const exitCode = Number(msg.exitCode ?? 0);
        const isError = exitCode !== 0 || this.error !== null;
        let subtype = 'success';
        if (isError) subtype = this.error ? 'error' : `exit code ${exitCode}`;
        this.result = {
          isError,
          subtype,
          text: isError ? (this.error ?? this.lastText) : this.lastText,
        };
        events.push({ type: 'usage', usage: this.usage() });
        break;
      }
      default:
        break;
    }
    return events;
  }
}
