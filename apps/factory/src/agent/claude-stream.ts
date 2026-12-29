import { type EventBody, type Usage, ZERO_USAGE } from '@ai-factory/shared';
import { estimateCost, type TokenCounts } from './prices';
import { clip, describeToolInput, toolOutput, toolResultText } from './text';
import type { AgentStream } from './types';

interface ClaudeResult {
  isError: boolean;
  subtype: string;
  text: string;
  costUsd: number;
  tokens: Tokens | null;
}

interface Tokens extends TokenCounts {
  hasCacheWrite: boolean;
}

interface ModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

function modelTokens(modelUsage: unknown): Tokens | null {
  if (!modelUsage || typeof modelUsage !== 'object') return null;
  const t: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, hasCacheWrite: false };
  for (const m of Object.values(modelUsage as Record<string, ModelUsage>)) {
    t.input += m.inputTokens ?? 0;
    t.output += m.outputTokens ?? 0;
    t.cacheRead += m.cacheReadInputTokens ?? 0;
    t.cacheWrite += m.cacheCreationInputTokens ?? 0;
    t.hasCacheWrite ||= m.cacheCreationInputTokens !== undefined;
  }
  return t.input || t.output || t.cacheRead || t.cacheWrite ? t : null;
}

export class ClaudeStreamParser implements AgentStream {
  private readonly toolNames = new Map<string, string>();
  private readonly messageUsage = new Map<string, TokenCounts>();
  private messagesHaveCacheWrite = false;
  result: ClaudeResult | null = null;
  model: string | null = null;

  private messageTotals(): Tokens {
    const t: Tokens = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      hasCacheWrite: this.messagesHaveCacheWrite,
    };
    for (const m of this.messageUsage.values()) {
      t.input += m.input;
      t.output += m.output;
      t.cacheRead += m.cacheRead;
      t.cacheWrite += m.cacheWrite;
    }
    return t;
  }

  usage(): Usage {
    const t = this.result?.tokens ?? this.messageTotals();
    return {
      ...ZERO_USAGE,
      inputTokens: t.input + t.cacheWrite,
      outputTokens: t.output,
      cacheReadTokens: t.cacheRead,
      ...(t.hasCacheWrite ? { cacheWriteTokens: t.cacheWrite } : {}),
      costUsd: this.result ? this.result.costUsd : estimateCost(this.model, t),
    };
  }

  push(line: string): EventBody[] {
    const trimmed = line.trim();
    if (!trimmed) return [];
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return [{ type: 'log', level: 'info', text: clip(trimmed) }];
    }
    const events: EventBody[] = [];
    const parent = msg.parent_tool_use_id;
    const fromSubagent = typeof parent === 'string' && parent ? { parentCallId: parent } : {};
    switch (msg.type) {
      case 'system': {
        if (msg.subtype === 'init') {
          this.model = typeof msg.model === 'string' ? msg.model : null;
          events.push({
            type: 'message',
            role: 'system',
            text: `Claude Code started. Model: ${this.model ?? 'unknown'}.`,
          });
        }
        break;
      }
      case 'assistant': {
        const m = (msg.message ?? {}) as { id?: string; content?: unknown[]; usage?: Record<string, number> };
        if (m.id && m.usage) {
          this.messagesHaveCacheWrite ||= typeof m.usage.cache_creation_input_tokens === 'number';
          this.messageUsage.set(m.id, {
            input: m.usage.input_tokens ?? 0,
            output: m.usage.output_tokens ?? 0,
            cacheRead: m.usage.cache_read_input_tokens ?? 0,
            cacheWrite: m.usage.cache_creation_input_tokens ?? 0,
          });
        }
        for (const block of m.content ?? []) {
          const b = block as {
            type?: string;
            text?: string;
            id?: string;
            name?: string;
            input?: Record<string, unknown>;
          };
          if (b.type === 'text' && b.text?.trim()) {
            events.push({ type: 'message', role: 'assistant', text: clip(b.text), ...fromSubagent });
          } else if (b.type === 'tool_use' && b.id && b.name) {
            this.toolNames.set(b.id, b.name);
            events.push({
              type: 'tool.call',
              callId: b.id,
              name: b.name,
              input: describeToolInput(b.input),
              ...fromSubagent,
            });
          }
        }
        if (m.usage) events.push({ type: 'usage', usage: this.usage() });
        break;
      }
      case 'user': {
        const m = (msg.message ?? {}) as { content?: unknown };
        if (!Array.isArray(m.content)) break;
        for (const block of m.content) {
          const b = block as { type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean };
          if (b.type !== 'tool_result' || !b.tool_use_id) continue;
          const name = this.toolNames.get(b.tool_use_id) ?? 'tool';
          events.push({
            type: 'tool.result',
            callId: b.tool_use_id,
            name,
            ok: !b.is_error,
            ...toolOutput(toolResultText(b.content)),
            ...fromSubagent,
          });
        }
        break;
      }
      case 'result': {
        this.result = {
          isError: Boolean(msg.is_error),
          subtype: String(msg.subtype ?? ''),
          text: typeof msg.result === 'string' ? msg.result : '',
          costUsd: Number(msg.total_cost_usd ?? 0),
          tokens: modelTokens(msg.modelUsage),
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
