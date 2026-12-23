import type { PowerConfig } from '../config';
import { azureVmProvider } from './azure-vm';
import type { PowerProvider } from './power-provider';

export function createPowerProvider(config: PowerConfig, env: NodeJS.ProcessEnv = process.env): PowerProvider {
  switch (config.provider) {
    case 'azure-vm':
      return azureVmProvider(config, env);
  }
}
