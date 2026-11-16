/**
 * The single event format of agent runs.
 * Each agent implementation converts its own output to this format.
 * The dashboard reads only this format.
 */
export const EVENT_FORMAT_VERSION = 1;

export type EventSource = 'factory' | 'runner' | 'agent';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
}

export const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0 };

export type FindingSeverity = 'blocking' | 'major' | 'minor' | 'info';

export interface Finding {
  /** The role that found the problem, for example "review" or "qa". */
  source: string;
  severity: FindingSeverity;
  title: string;
  detail?: string;
  file?: string;
  line?: number;
}

export type RunOutcome = 'succeeded' | 'failed' | 'blocked' | 'cancelled';

/** The payload of each event type. The factory adds the common fields. */
export type EventBody =
  | {
      type: 'run.started';
      step: string;
      role: string;
      agent: string;
      runner: string;
      round: number;
      attempt: number;
      /** The model level of the step and the model that factory.yaml gives for it. Older events have no value. */
      modelTier?: string;
      model?: string | null;
    }
  | { type: 'log'; level: 'debug' | 'info' | 'warn' | 'error'; text: string }
  | { type: 'message'; role: 'assistant' | 'user' | 'system'; text: string }
  | { type: 'tool.call'; callId: string; name: string; input: string }
  | { type: 'tool.result'; callId: string; name: string; ok: boolean; output: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'artifact'; name: string; bytes: number }
  | { type: 'finding'; finding: Finding }
  | { type: 'run.finished'; outcome: RunOutcome | 'interrupted'; durationMs: number; usage: Usage; error?: string };

export type EventType = EventBody['type'];

export type RunEvent = EventBody & {
  v: typeof EVENT_FORMAT_VERSION;
  seq: number;
  ts: string;
  taskId: number;
  runId: string;
  source: EventSource;
};

/** The function that agents and runners use to send events. */
export type Emit = (source: EventSource, body: EventBody) => void;
