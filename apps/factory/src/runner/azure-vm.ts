import type { VirtualMachinesOperations } from '@azure/arm-compute';
import { ComputeManagementClient } from '@azure/arm-compute';
import type { PowerConfig } from '../config';
import { errorMessage } from '../util';
import { azureCredential } from './azure-credential';
import type { PowerProvider, PowerState } from './power';

type VmClient = Pick<VirtualMachinesOperations, 'instanceView' | 'beginStart' | 'beginDeallocate'>;

const STATES: Record<string, PowerState> = {
  'PowerState/running': 'running',
  'PowerState/starting': 'starting',
  'PowerState/stopped': 'stopped',
  'PowerState/deallocated': 'stopped',
  'PowerState/stopping': 'stopping',
  'PowerState/deallocating': 'stopping',
  'PowerState/unknown': 'unknown',
};

export class AzureVmProvider implements PowerProvider {
  constructor(
    private readonly resourceGroup: string,
    private readonly vm: string,
    private readonly client: VmClient,
  ) {}

  async state(): Promise<PowerState> {
    const view = await this.call('read the state of', () => this.client.instanceView(this.resourceGroup, this.vm));
    const code = view.statuses?.find((s) => s.code?.startsWith('PowerState/'))?.code;
    if (!code) return 'unknown';
    const state = STATES[code];
    if (!state) throw new Error(`The Azure VM ${this.vm} has an unknown power state: ${code}.`);
    return state;
  }

  async start(): Promise<void> {
    await this.call('start', () => this.client.beginStart(this.resourceGroup, this.vm));
  }

  async stop(): Promise<void> {
    await this.call('deallocate', () => this.client.beginDeallocate(this.resourceGroup, this.vm));
  }

  private async call<T>(action: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw new Error(`Cannot ${action} the Azure VM ${this.vm}: ${errorMessage(err)}`);
    }
  }
}

export function azureVmProvider(
  config: Extract<PowerConfig, { provider: 'azure-vm' }>,
  env: NodeJS.ProcessEnv,
): AzureVmProvider {
  const client = new ComputeManagementClient(
    azureCredential(env, { user: 'The Azure VM provider', extraEnv: ['AZURE_SUBSCRIPTION_ID'] }),
    env.AZURE_SUBSCRIPTION_ID as string,
  );
  return new AzureVmProvider(config.resourceGroup, config.vm, client.virtualMachines);
}
