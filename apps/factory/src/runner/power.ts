import type { PowerConfig } from '../config';
import { azureVmProvider } from './azure-vm';

// 'unknown' is a transition with no power status. Azure shows it for some seconds after a start or a deallocate.
export const POWER_STATES = ['stopped', 'starting', 'running', 'stopping', 'unknown'] as const;
export type PowerState = (typeof POWER_STATES)[number];

export interface PowerProvider {
  state(): Promise<PowerState>;
  /** Returns when the cloud accepts the request. The caller reads state() again. */
  start(): Promise<void>;
  /** Frees the CPU: deallocate in Azure. Returns when the cloud accepts the request. */
  stop(): Promise<void>;
}

export function createPowerProvider(config: PowerConfig, env: NodeJS.ProcessEnv = process.env): PowerProvider {
  switch (config.provider) {
    case 'azure-vm':
      return azureVmProvider(config, env);
  }
}
