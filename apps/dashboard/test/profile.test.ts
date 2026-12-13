import type { ProfileDto } from '@ai-factory/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bellState,
  getProfile,
  profileBody,
  profileForm,
  saveProfile,
  subscribe,
  toggleBell,
  unsubscribe,
} from '../src/profile';

afterEach(() => vi.unstubAllGlobals());

const profile = (over: Partial<ProfileDto> = {}): ProfileDto => ({
  email: 'me@example.com',
  defaultEmail: 'login@example.com',
  repos: ['o/a'],
  viewableRepos: ['o/a', 'o/b'],
  emailEnabled: true,
  ...over,
});

function mockFetch(answer: ProfileDto = profile()) {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => answer,
  }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('profile API', () => {
  it('sends the method, the path, and the body', async () => {
    const fetchMock = mockFetch();
    await getProfile();
    await saveProfile({ email: 'a@b.c', repos: ['o/a'] });
    await subscribe('owner/repo');
    await unsubscribe('owner/repo');
    const calls = fetchMock.mock.calls as unknown as [string, { method: string; body?: string }][];
    expect(calls.map(([url, init]) => [init.method, url])).toEqual([
      ['GET', '/api/profile'],
      ['PUT', '/api/profile'],
      ['PUT', '/api/profile/subscriptions/owner%2Frepo'],
      ['DELETE', '/api/profile/subscriptions/owner%2Frepo'],
    ]);
    expect(JSON.parse(calls[1]![1].body!)).toEqual({
      email: 'a@b.c',
      repos: ['o/a'],
    });
  });
});

describe('profileForm', () => {
  it('uses the saved email, then the login email, then an empty text', () => {
    expect(profileForm(profile()).email).toBe('me@example.com');
    expect(profileForm(profile({ email: null })).email).toBe('login@example.com');
    expect(profileForm(profile({ email: null, defaultEmail: null })).email).toBe('');
  });

  it('has a row for each viewable repository', () => {
    expect(profileForm(profile()).repos).toEqual([
      { repo: 'o/a', on: true },
      { repo: 'o/b', on: false },
    ]);
  });
});

describe('profileBody', () => {
  it('trims the email and sends only the switched-on repositories', () => {
    const repos = [
      { repo: 'o/a', on: false },
      { repo: 'o/b', on: true },
    ];
    expect(profileBody({ email: '  x@y.z ', repos })).toEqual({
      email: 'x@y.z',
      repos: ['o/b'],
    });
    expect(profileBody({ email: '   ', repos }).email).toBeNull();
  });
});

describe('bellState', () => {
  it('shows the subscription', () => {
    expect(bellState(profile(), 'o/a')).toEqual({
      subscribed: true,
      disabled: false,
      tooltip: 'Email notifications for o/a',
      action: 'unsubscribe',
    });
    expect(bellState(profile(), 'o/b')).toMatchObject({
      subscribed: false,
      action: 'subscribe',
    });
  });

  it('opens the Profile page with no saved email', () => {
    expect(bellState(profile({ email: null }), 'o/b')).toEqual({
      subscribed: false,
      disabled: false,
      tooltip: 'Email notifications for o/b: set your email address on the Profile page',
      action: 'open-profile',
    });
  });

  it('is disabled when email is off', () => {
    expect(bellState(profile({ emailEnabled: false }), 'o/a')).toEqual({
      subscribed: true,
      disabled: true,
      tooltip: 'Email notifications are off in factory.yaml',
      action: 'none',
    });
  });
});

describe('toggleBell', () => {
  it('subscribes and unsubscribes', async () => {
    const next = profile({ repos: [] });
    const fetchMock = mockFetch(next);
    expect(await toggleBell(profile(), 'o/a')).toEqual(next);
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/profile/subscriptions/o%2Fa',
      expect.objectContaining({ method: 'DELETE' }),
    );
    await toggleBell(profile(), 'o/b');
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/profile/subscriptions/o%2Fb',
      expect.objectContaining({ method: 'PUT' }),
    );
  });

  it('calls no API to open the profile or when disabled', async () => {
    const fetchMock = mockFetch();
    expect(await toggleBell(profile({ email: null }), 'o/a')).toEqual({
      navigate: '/profile',
    });
    expect(await toggleBell(profile({ emailEnabled: false }), 'o/a')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
