/**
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

export const FINDING_SEVERITIES = ['blocking', 'major', 'minor', 'info'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export interface Finding {
  /** The role that found the problem, for example "review" or "qa". */
  source: string;
  severity: FindingSeverity;
  title: string;
  detail?: string;
  file?: string;
  line?: number;
}

export const RUN_OUTCOMES = ['succeeded', 'failed', 'blocked', 'cancelled'] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

/** The factory adds the common fields. */
export type EventBody =
  | {
      type: 'run.started';
      step: string;
      role: string;
      agent: string;
      runner: string;
      round: number;
      attempt: number;
      /** The model is from factory.yaml. Older events have no values. */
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

export type Emit = (source: EventSource, body: EventBody) => void;
