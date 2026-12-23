import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClientAssertionCredential, ClientSecretCredential } from '@azure/identity';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AzureVmProvider } from '../src/runner/azure-vm';
import { createPowerProvider } from '../src/runner/power';

const azure = vi.hoisted(() => ({
  clients: [] as { credential: unknown; subscription: string }[],
  started: [] as string[][],
}));

vi.mock('@azure/arm-compute', () => ({
  ComputeManagementClient: class {
    virtualMachines = { beginStart: async (...target: string[]) => void azure.started.push(target) };
    constructor(credential: unknown, subscription: string) {
      azure.clients.push({ credential, subscription });
    }
  },
}));

function fake(codes: string[] = [], fail?: string) {
  const calls: string[] = [];
  const client = {
    instanceView: async (rg: string, vm: string) => {
      calls.push(`instanceView ${rg} ${vm}`);
      if (fail) throw new Error(fail);
      return { statuses: [{ code: 'ProvisioningState/succeeded' }, ...codes.map((code) => ({ code }))] };
    },
    beginStart: async (rg: string, vm: string) => {
      calls.push(`beginStart ${rg} ${vm}`);
      if (fail) throw new Error(fail);
      return {};
    },
    beginDeallocate: async (rg: string, vm: string) => {
      calls.push(`beginDeallocate ${rg} ${vm}`);
      if (fail) throw new Error(fail);
      return {};
    },
  };
  // biome-ignore lint/suspicious/noExplicitAny: a partial fake of the Azure client
  return { calls, provider: new AzureVmProvider('rg', 'vm1', client as any) };
}

describe('AzureVmProvider', () => {
  it.each([
    ['PowerState/running', 'running'],
    ['PowerState/starting', 'starting'],
    ['PowerState/stopped', 'stopped'],
    ['PowerState/deallocated', 'stopped'],
    ['PowerState/stopping', 'stopping'],
    ['PowerState/deallocating', 'stopping'],
    ['PowerState/unknown', 'unknown'],
  ])('maps %s to %s', async (code, state) => {
    const { provider, calls } = fake([code]);
    expect(await provider.state()).toBe(state);
    expect(calls).toEqual(['instanceView rg vm1']);
  });

  it('gives unknown when the instance view has no power status', async () => {
    expect(await fake([]).provider.state()).toBe('unknown');
  });

  it('throws for a power code that it does not know', async () => {
    await expect(fake(['PowerState/hibernated']).provider.state()).rejects.toThrow(/vm1.*PowerState\/hibernated/);
  });

  it('starts with beginStart', async () => {
    const { provider, calls } = fake();
    await provider.start();
    expect(calls).toEqual(['beginStart rg vm1']);
  });

  it('stops with beginDeallocate only', async () => {
    const { provider, calls } = fake();
    await provider.stop();
    expect(calls).toEqual(['beginDeallocate rg vm1']);
  });

  it('adds the action, the VM name, and the Azure message to an error', async () => {
    const { provider } = fake([], 'denied');
    await expect(provider.state()).rejects.toThrow(/read the state.*vm1.*denied/);
    await expect(provider.start()).rejects.toThrow(/start.*vm1.*denied/);
    await expect(provider.stop()).rejects.toThrow(/deallocate.*vm1.*denied/);
  });
});

describe('createPowerProvider', () => {
  const config = {
    provider: 'azure-vm',
    resourceGroup: 'rg',
    vm: 'vm1',
    idleMinutes: 15,
    pollSeconds: 2,
    startMinutes: 5,
    stopMinutes: 10,
  } as const;
  const env = {
    AZURE_TENANT_ID: '11111111-1111-1111-1111-111111111111',
    AZURE_CLIENT_ID: '22222222-2222-2222-2222-222222222222',
    AZURE_CLIENT_SECRET: 'secret-value',
    AZURE_SUBSCRIPTION_ID: '33333333-3333-3333-3333-333333333333',
  };

  beforeEach(() => {
    azure.clients.length = 0;
    azure.started.length = 0;
  });

  it('names each missing variable and no value', () => {
    const { AZURE_CLIENT_SECRET: _, ...rest } = env;
    let message = '';
    try {
      createPowerProvider(config, { ...rest, AZURE_TENANT_ID: '' });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('AZURE_CLIENT_SECRET');
    expect(message).toContain('AZURE_TENANT_ID');
    for (const v of Object.values(rest)) if (v) expect(message).not.toContain(v);
  });

  it('starts the configured VM of the subscription with the client secret', async () => {
    await createPowerProvider(config, env).start();
    expect(azure.clients).toEqual([
      { credential: expect.any(ClientSecretCredential), subscription: env.AZURE_SUBSCRIPTION_ID },
    ]);
    expect(azure.started).toEqual([['rg', 'vm1']]);
  });

  describe('with no AZURE_CLIENT_SECRET', () => {
    const { AZURE_CLIENT_SECRET: _, ...noSecret } = env;
    const federation = {
      ...noSecret,
      AZURE_FEDERATION_ISSUER: 'https://issuer.example',
      AZURE_FEDERATION_SUBJECT: 'ai-factory',
    };

    it('needs the AZURE_FEDERATION_* variables', () => {
      expect(() => createPowerProvider(config, noSecret)).toThrow(
        /AZURE_FEDERATION_ISSUER, AZURE_FEDERATION_SUBJECT, AZURE_FEDERATION_KEY_FILE/,
      );
    });

    it('names the key file that it cannot read', () => {
      expect(() =>
        createPowerProvider(config, { ...federation, AZURE_FEDERATION_KEY_FILE: '/no/such/federation.key' }),
      ).toThrow(/AZURE_FEDERATION_KEY_FILE \/no\/such\/federation.key/);
    });

    it('uses the key file for the login', () => {
      const keyFile = join(mkdtempSync(join(tmpdir(), 'azure-fed-')), 'federation.key');
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
      createPowerProvider(config, { ...federation, AZURE_FEDERATION_KEY_FILE: keyFile });
      expect(azure.clients[0]?.credential).toBeInstanceOf(ClientAssertionCredential);
    });
  });
});
