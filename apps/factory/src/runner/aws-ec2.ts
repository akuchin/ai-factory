import { DescribeInstancesCommand, EC2Client, StartInstancesCommand, StopInstancesCommand } from '@aws-sdk/client-ec2';
import type { PowerConfig } from '../config';
import { errorMessage } from '../util';
import type { PowerProvider, PowerState } from './power-provider';

const STATES: Record<string, PowerState> = {
  pending: 'starting',
  running: 'running',
  stopping: 'stopping',
  stopped: 'stopped',
  'shutting-down': 'stopping',
  terminated: 'stopped',
};

export class AwsEc2Provider implements PowerProvider {
  constructor(
    private readonly instanceId: string,
    private readonly client: EC2Client,
  ) {}

  async state(): Promise<PowerState> {
    const out = await this.call('read the state of', () =>
      this.client.send(new DescribeInstancesCommand({ InstanceIds: [this.instanceId] })),
    );
    const name = out.Reservations?.[0]?.Instances?.[0]?.State?.Name;
    if (!name) return 'unknown';
    const state = STATES[name];
    if (!state) throw new Error(`The EC2 instance ${this.instanceId} has an unknown state: ${name}.`);
    return state;
  }

  async start(): Promise<void> {
    await this.call('start', () => this.client.send(new StartInstancesCommand({ InstanceIds: [this.instanceId] })));
  }

  async stop(): Promise<void> {
    await this.call('stop', () => this.client.send(new StopInstancesCommand({ InstanceIds: [this.instanceId] })));
  }

  private async call<T>(action: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw new Error(`Cannot ${action} the EC2 instance ${this.instanceId}: ${errorMessage(err)}`);
    }
  }
}

export function awsEc2Provider(config: Extract<PowerConfig, { provider: 'aws-ec2' }>): AwsEc2Provider {
  const client = new EC2Client({
    region: config.region,
    // why: the SDK has no time limit by default, and a stalled call would keep the runner in "stopping" with no end.
    requestHandler: { connectionTimeout: 5000, requestTimeout: 30000, throwOnRequestTimeout: true },
  });
  return new AwsEc2Provider(config.instanceId, client);
}
