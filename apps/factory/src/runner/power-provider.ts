const POWER_STATES = ['stopped', 'starting', 'running', 'stopping', 'unknown'] as const;
export type PowerState = (typeof POWER_STATES)[number];

export interface PowerProvider {
  state(): Promise<PowerState>;
  start(): Promise<void>;
  stop(): Promise<void>;
}
