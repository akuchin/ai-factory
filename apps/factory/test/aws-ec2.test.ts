import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EC2Client } from '@aws-sdk/client-ec2';
import { afterEach, describe, expect, it } from 'vitest';
import { AwsEc2Provider } from '../src/runner/aws-ec2';

const ID = 'i-0123456789abcdef0';
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

async function fakeEc2(answer: { status?: number; body: string }) {
  const requests: Record<string, string>[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { Version: _, ...params } = Object.fromEntries(new URLSearchParams(body));
    requests.push(params);
    res.writeHead(answer.status ?? 200, { 'content-type': 'text/xml' }).end(answer.body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const client = new EC2Client({
    region: 'eu-central-1',
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    credentials: { accessKeyId: 'a', secretAccessKey: 'b' },
    maxAttempts: 1,
  });
  stops.push(() => {
    client.destroy();
    server.close();
  });
  return { requests, provider: new AwsEc2Provider(ID, client) };
}

const described = (state: string) =>
  `<DescribeInstancesResponse><reservationSet><item><instancesSet><item><instanceId>${ID}</instanceId><instanceState><code>0</code><name>${state}</name></instanceState></item></instancesSet></item></reservationSet></DescribeInstancesResponse>`;

describe('AwsEc2Provider', () => {
  it.each([
    ['pending', 'starting'],
    ['running', 'running'],
    ['stopping', 'stopping'],
    ['stopped', 'stopped'],
    ['shutting-down', 'stopping'],
    ['terminated', 'stopped'],
  ])('maps %s to %s', async (name, state) => {
    const { provider, requests } = await fakeEc2({ body: described(name) });
    expect(await provider.state()).toBe(state);
    expect(requests).toEqual([{ Action: 'DescribeInstances', 'InstanceId.1': ID }]);
  });

  it('gives unknown when the answer has no instance', async () => {
    const { provider } = await fakeEc2({
      body: '<DescribeInstancesResponse><reservationSet/></DescribeInstancesResponse>',
    });
    expect(await provider.state()).toBe('unknown');
  });

  it('throws for a state that it does not know', async () => {
    const { provider } = await fakeEc2({ body: described('frozen') });
    await expect(provider.state()).rejects.toThrow(/i-0123456789abcdef0.*frozen/);
  });

  it('starts and stops only its instance, with no force and no hibernation', async () => {
    const { provider, requests } = await fakeEc2({ body: '<Response/>' });
    await provider.start();
    await provider.stop();
    expect(requests).toEqual([
      { Action: 'StartInstances', 'InstanceId.1': ID },
      { Action: 'StopInstances', 'InstanceId.1': ID },
    ]);
  });

  it('adds the action, the instance, and the AWS message to an error', async () => {
    const { provider } = await fakeEc2({
      status: 403,
      body: '<Response><Errors><Error><Code>UnauthorizedOperation</Code><Message>not permitted</Message></Error></Errors></Response>',
    });
    await expect(provider.state()).rejects.toThrow(/read the state of.*i-0123456789abcdef0.*not permitted/);
    await expect(provider.start()).rejects.toThrow(/start.*i-0123456789abcdef0.*not permitted/);
    await expect(provider.stop()).rejects.toThrow(/stop.*i-0123456789abcdef0.*not permitted/);
  });
});
