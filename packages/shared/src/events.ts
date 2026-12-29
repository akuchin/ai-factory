export const EVENT_FORMAT_VERSION = 1;

export type EventSource = 'factory' | 'runner' | 'agent';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
  costUsd: number;
}

export const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0 };

export const FINDING_SEVERITIES = ['blocking', 'major', 'minor', 'info'] as const;
type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export interface Finding {
  source: string;
  severity: FindingSeverity;
  title: string;
  detail?: string;
  file?: string;
  line?: number;
}

export const RUN_OUTCOMES = ['succeeded', 'failed', 'blocked', 'cancelled', 'needs_repos'] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

export type EventBody =
  | {
      type: 'run.started';
      step: string;
      role: string;
      agent: string;
      runner: string;
      round: number;
      attempt: number;
      modelTier?: string;
      model?: string | null;
    }
  | { type: 'log'; level: 'debug' | 'info' | 'warn' | 'error'; text: string }
  | { type: 'message'; role: 'assistant' | 'user' | 'system'; text: string; parentCallId?: string }
  | { type: 'tool.call'; callId: string; name: string; input: string; parentCallId?: string }
  | {
      type: 'tool.result';
      callId: string;
      name: string;
      ok: boolean;
      output: string;
      outputChars?: number;
      parentCallId?: string;
    }
  | { type: 'usage'; usage: Usage }
  | { type: 'artifact'; name: string; bytes: number }
  | { type: 'finding'; finding: Finding }
  | { type: 'run.finished'; outcome: RunOutcome | 'interrupted'; durationMs: number; usage: Usage; error?: string };

export type EmitBody = EventBody & { streamLine?: number };

export type RunEvent = EmitBody & {
  v: typeof EVENT_FORMAT_VERSION;
  seq: number;
  ts: string;
  taskId: number;
  runId: string;
  source: EventSource;
};

export type Emit = (source: EventSource, body: EmitBody) => void;
