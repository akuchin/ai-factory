import type { VirtualMachinesOperations } from '@azure/arm-compute';
import { ComputeManagementClient } from '@azure/arm-compute';
import { readFileSync } from 'node:fs';
import { ClientAssertionCredential, ClientSecretCredential, type TokenCredential } from '@azure/identity';
import { AZURE_FEDERATION_ENV, type PowerConfig } from '../config';
import { errorMessage } from '../util';
import { federationAssertion } from './azure-federation';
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
    // During a start or a deallocate, the instance view can have only ProvisioningState/updating.
    if (!code) return 'unknown';
    const state = STATES[code];
    if (!state) throw new Error(`The Azure VM ${this.vm} has an unknown power state: ${code}.`);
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
  const client = new ComputeManagementClient(azureCredential(env), env.AZURE_SUBSCRIPTION_ID as string);
  return new AzureVmProvider(config.resourceGroup, config.vm, client.virtualMachines);
}

// A company tenant often does not let a user make a service principal with a secret.
// Then the factory logs in as a managed identity with a federated credential.
function azureCredential(env: NodeJS.ProcessEnv): TokenCredential {
  const login = env.AZURE_CLIENT_SECRET ? [] : AZURE_FEDERATION_ENV;
  const missing = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_SUBSCRIPTION_ID', ...login].filter((n) => !env[n]);
  if (missing.length)
    throw new Error(
      `The Azure VM provider needs these environment variables: ${missing.join(', ')}. ` +
        'For the login, set AZURE_CLIENT_SECRET or the AZURE_FEDERATION_* variables.',
    );
  const tenant = env.AZURE_TENANT_ID as string;
  const clientId = env.AZURE_CLIENT_ID as string;
  if (env.AZURE_CLIENT_SECRET) return new ClientSecretCredential(tenant, clientId, env.AZURE_CLIENT_SECRET);

  const keyFile = env.AZURE_FEDERATION_KEY_FILE as string;
  let keyPem: string;
  try {
    keyPem = readFileSync(keyFile, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read AZURE_FEDERATION_KEY_FILE ${keyFile}: ${errorMessage(err)}`);
  }
  const issuer = env.AZURE_FEDERATION_ISSUER as string;
  const subject = env.AZURE_FEDERATION_SUBJECT as string;
  return new ClientAssertionCredential(tenant, clientId, async () => federationAssertion(keyPem, issuer, subject));
}
