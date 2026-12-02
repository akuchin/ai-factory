import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, connect, startFake, type Fake } from './fake';

let fake: Fake;

beforeAll(async () => {
  fake = await startFake();
});

afterAll(() => fake.close());

describe('tool errors', () => {
  it.each([
    [
      401,
      'The factory refused the token: it is unknown, revoked, or expired. Make a new token on the API tokens page of the dashboard.',
    ],
    [403, 'The token cannot do this. API tokens can only read.'],
    [404, 'Not found. The task can be in a repository that is not in the list of the token.'],
    [500, 'The factory answered 500: forced 500'],
  ])('API %i', async (status, text) => {
    fake.data.status = { '/api/tasks/live': status };
    const client = await connect(fake.url);
    const r = await call(client, 'factory_tasks');
    expect(r.isError).toBe(true);
    expect(r.text).toBe(text);
  });

  it('no answer', async () => {
    const client = await connect('http://127.0.0.1:1');
    const r = await call(client, 'factory_tasks');
    expect(r.isError).toBe(true);
    expect(r.text).toBe(
      'The factory at http://127.0.0.1:1 does not answer. Check FACTORY_URL and that the factory runs.',
    );
  });
});
