import type { PowerConfig } from '../config';
import { azureVmProvider } from './azure-vm';

const POWER_STATES = ['stopped', 'starting', 'running', 'stopping', 'unknown'] as const;
export type PowerState = (typeof POWER_STATES)[number];

export interface PowerProvider {
  state(): Promise<PowerState>;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export function createPowerProvider(config: PowerConfig, env: NodeJS.ProcessEnv = process.env): PowerProvider {
  switch (config.provider) {
    case 'azure-vm':
      return azureVmProvider(config, env);
  }
}
