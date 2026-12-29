import { type EventBody, type Usage, ZERO_USAGE } from '@ai-factory/shared';
import { clip, describeToolInput, roundUsd, toolOutput } from './text';
import type { AgentStream, AgentStreamResult } from './types';

interface Tokens {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
}

interface Part {
  text?: unknown;
  tool?: unknown;
  callID?: unknown;
  reason?: unknown;
  cost?: unknown;
  tokens?: Tokens;
  state?: { status?: unknown; input?: unknown; output?: unknown; error?: unknown; attachments?: unknown };
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const imagesOf = (attachments: unknown): string[] =>
  (Array.isArray(attachments) ? (attachments as { mime?: unknown }[]) : [])
    .filter((a) => String(a?.mime).startsWith('image/'))
    .map(() => '[image]');

export class OpenCodeStreamParser implements AgentStream {
  private lastText = '';
  private error: string | null = null;
  private cost = 0;
  private input = 0;
  private output = 0;
  private cacheRead = 0;
  private cacheWrite: number | null = null;
  result: AgentStreamResult | null = null;
  model: string | null = null;

  usage(): Usage {
    return {
      ...ZERO_USAGE,
      inputTokens: this.input,
      outputTokens: this.output,
      cacheReadTokens: this.cacheRead,
      ...(this.cacheWrite === null ? {} : { cacheWriteTokens: this.cacheWrite }),
      costUsd: roundUsd(this.cost),
    };
  }

  push(line: string): EventBody[] {
    const trimmed = line.trim();
    if (!trimmed) return [];
    let msg: { type?: unknown; part?: Part; error?: { name?: unknown; data?: { message?: unknown } } };
    try {
      msg = JSON.parse(trimmed) as typeof msg;
    } catch {
      return [{ type: 'log', level: 'info', text: clip(trimmed) }];
    }
    const part = msg.part ?? {};
    const events: EventBody[] = [];
    switch (msg.type) {
      case 'text': {
        const text = typeof part.text === 'string' ? part.text : '';
        if (text.trim()) {
          this.lastText = text;
          events.push({ type: 'message', role: 'assistant', text: clip(text) });
        }
        break;
      }
      case 'tool_use': {
        const callId = typeof part.callID === 'string' ? part.callID : '';
        const name = typeof part.tool === 'string' ? part.tool : '';
        if (!callId || !name) break;
        const state = part.state ?? {};
        events.push({ type: 'tool.call', callId, name, input: describeToolInput(state.input) });
        if (state.status === 'completed' || state.status === 'error') {
          const raw = state.status === 'completed' ? state.output : state.error;
          const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
          events.push({
            type: 'tool.result',
            callId,
            name,
            ok: state.status === 'completed',
            ...toolOutput([text, ...imagesOf(state.attachments)].filter(Boolean).join('\n')),
          });
        }
        break;
      }
      case 'step_finish': {
        this.cost += num(part.cost);
        const write = part.tokens?.cache?.write;
        if (typeof write === 'number') this.cacheWrite = (this.cacheWrite ?? 0) + num(write);
        this.input += num(part.tokens?.input) + num(write);
        this.output += num(part.tokens?.output) + num(part.tokens?.reasoning);
        this.cacheRead += num(part.tokens?.cache?.read);
        if (this.error === null) {
          this.result = {
            isError: false,
            subtype: typeof part.reason === 'string' ? part.reason : 'stop',
            text: this.lastText,
          };
        }
        events.push({ type: 'usage', usage: this.usage() });
        break;
      }
      case 'error': {
        const data = msg.error?.data?.message;
        this.error = typeof data === 'string' ? data : JSON.stringify(msg.error ?? 'unknown error');
        this.result = { isError: true, subtype: 'error', text: this.error };
        events.push({ type: 'log', level: 'error', text: clip(`OpenCode: ${this.error}`) });
        break;
      }
      default:
        break;
    }
    return events;
  }
}
