import type { PowerConfig } from '../config';
import { awsEc2Provider } from './aws-ec2';
import { azureVmProvider } from './azure-vm';
import type { PowerProvider } from './power-provider';

export function createPowerProvider(config: PowerConfig, env: NodeJS.ProcessEnv = process.env): PowerProvider {
  switch (config.provider) {
    case 'azure-vm':
      return azureVmProvider(config, env);
    case 'aws-ec2':
      return awsEc2Provider(config);
  }
}

export function vmNameOf(config: PowerConfig): string {
  switch (config.provider) {
    case 'azure-vm':
      return config.vm;
    case 'aws-ec2':
      return config.instanceId;
  }
}
