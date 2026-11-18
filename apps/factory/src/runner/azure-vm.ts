import type { VirtualMachinesOperations } from '@azure/arm-compute';
import { ComputeManagementClient } from '@azure/arm-compute';
import { ClientSecretCredential } from '@azure/identity';
import { AZURE_ENV, type PowerConfig } from '../config';
import { errorMessage } from '../util';
import type { PowerProvider, PowerState } from './power';

type VmClient = Pick<VirtualMachinesOperations, 'instanceView' | 'beginStart' | 'beginDeallocate'>;

const STATES: Record<string, PowerState> = {
  'PowerState/running': 'running',
  'PowerState/starting': 'starting',
  'PowerState/stopped': 'stopped',
  'PowerState/deallocated': 'stopped',
  'PowerState/stopping': 'stopping',
  'PowerState/deallocating': 'stopping',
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
    const state = code ? STATES[code] : undefined;
    if (!state)
      throw new Error(`The Azure VM ${this.vm} has an unknown power state: ${code ?? 'no PowerState status'}.`);
    return state;
  }

  // The begin* call returns when Azure accepts the request. The pool controls the wait and reads state().
  async start(): Promise<void> {
    await this.call('start', () => this.client.beginStart(this.resourceGroup, this.vm));
  }

  // Only deallocate ends the CPU cost. A VM that is only powered off still costs the full price.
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
  const missing = AZURE_ENV.filter((n) => !env[n]);
  if (missing.length)
    throw new Error(`The Azure VM provider needs these environment variables: ${missing.join(', ')}.`);
  const credential = new ClientSecretCredential(
    env.AZURE_TENANT_ID as string,
    env.AZURE_CLIENT_ID as string,
    env.AZURE_CLIENT_SECRET as string,
  );
  const client = new ComputeManagementClient(credential, env.AZURE_SUBSCRIPTION_ID as string);
  return new AzureVmProvider(config.resourceGroup, config.vm, client.virtualMachines);
}
