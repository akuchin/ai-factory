import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, connect, startFake, type Fake } from './fake';

let fake: Fake;

beforeAll(async () => {
  fake = await startFake();
});

afterAll(() => fake.close());

describe('tool errors', () => {
  it.each([
    [401, 'API tokens page'],
    [403, 'only read'],
    [404, 'list of the token'],
    [500, 'forced 500'],
  ])('for the answer %i, tells the cause: %s', async (status, text) => {
    fake.data.status = { '/api/tasks/live': status };
    const client = await connect(fake.url);
    const r = await call(client, 'factory_tasks');
    expect(r.isError).toBe(true);
    expect(r.text).toContain(text);
  });

  it('names the address and the setting when the factory does not answer', async () => {
    const client = await connect('http://127.0.0.1:1');
    const r = await call(client, 'factory_tasks');
    expect(r.isError).toBe(true);
    expect(r.text).toContain('http://127.0.0.1:1');
    expect(r.text).toContain('FACTORY_URL');
  });
});
