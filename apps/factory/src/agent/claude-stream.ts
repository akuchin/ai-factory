import { type EventBody, type Usage, ZERO_USAGE } from '@ai-factory/shared';
import { estimateCost, type TokenCounts } from './prices';

/** The last line of a Claude Code run. */
export interface ClaudeResult {
  isError: boolean;
  subtype: string;
  text: string;
  costUsd: number;
  numTurns: number;
  sessionId?: string;
}

const MAX_TEXT = 4000;

function clip(text: string, max = MAX_TEXT): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text;
}

function toText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : ''))
      .filter(Boolean)
      .join('\n');
  }
  return content == null ? '' : JSON.stringify(content);
}

/** A short form of a tool input for the log: the command, the path, or the pattern. */
function describeInput(input: Record<string, unknown>): string {
  const pick = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : undefined);
  const main =
    pick('command') ?? pick('file_path') ?? pick('path') ?? pick('pattern') ?? pick('url') ?? pick('description');
  return clip(main ?? JSON.stringify(input), 1000);
}

/**
 * Converts the output of "claude -p --output-format stream-json --verbose" to run events.
 * Each line of the output is one JSON object. The parser keeps the state between lines:
 * the names of open tool calls and the token usage of each model message.
 */
export class ClaudeStreamParser {
  private readonly toolNames = new Map<string, string>();
  /** Claude Code sends one line for each content block. The blocks of one message share the usage. */
  private readonly messageUsage = new Map<string, TokenCounts>();
  result: ClaudeResult | null = null;
  model: string | null = null;

  private totals(): TokenCounts {
    const t: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const m of this.messageUsage.values()) {
      t.input += m.input;
      t.output += m.output;
      t.cacheRead += m.cacheRead;
      t.cacheWrite += m.cacheWrite;
    }
    return t;
  }

  /**
   * The usage so far. Before the result line, the cost is an estimate from the tokens and the model price.
   * The result line gives the exact cost.
   */
  usage(): Usage {
    const t = this.totals();
    return {
      ...ZERO_USAGE,
      inputTokens: t.input + t.cacheWrite,
      outputTokens: t.output,
      cacheReadTokens: t.cacheRead,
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
            events.push({ type: 'message', role: 'assistant', text: clip(b.text) });
          } else if (b.type === 'tool_use' && b.id && b.name) {
            this.toolNames.set(b.id, b.name);
            events.push({ type: 'tool.call', callId: b.id, name: b.name, input: describeInput(b.input ?? {}) });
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
            output: clip(toText(b.content), 2000),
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
          numTurns: Number(msg.num_turns ?? 0),
          sessionId: typeof msg.session_id === 'string' ? msg.session_id : undefined,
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
