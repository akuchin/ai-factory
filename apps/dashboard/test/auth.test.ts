import type { MeDto } from '@ai-factory/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const one = [{ id: 'kc', name: 'Keycloak' }];
const two = [...one, { id: 'a0', name: 'Auth0' }];

function stub(pathname: string, providers: unknown, ok = true) {
  const assign = vi.fn();
  const fetchMock = vi
    .fn()
    .mockResolvedValue({ ok, status: ok ? 200 : 500, statusText: 'x', json: async () => providers });
  vi.stubGlobal('location', { pathname, search: '?tab=spec', assign });
  vi.stubGlobal('fetch', fetchMock);
  return { assign, fetchMock };
}

const load = async () => {
  vi.resetModules();
  return import('../src/auth');
};

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe('loginTarget', () => {
  it('builds the target by the count of providers', async () => {
    const { loginTarget } = await load();
    expect(loginTarget(one, '/tasks/12?tab=spec')).toBe('/api/auth/login/kc?returnTo=%2Ftasks%2F12%3Ftab%3Dspec');
    expect(loginTarget(two, '/a')).toBe('/login?returnTo=%2Fa');
    expect(loginTarget([], '/a')).toBeNull();
    expect(loginTarget([{ id: 'a/b?c', name: 'x' }], '/')).toBe('/api/auth/login/a%2Fb%3Fc?returnTo=%2F');
  });
});

describe('safePath', () => {
  it('accepts only a local path', async () => {
    const { safePath } = await load();
    expect(safePath('/a?b=1')).toBe('/a?b=1');
    for (const v of ['//evil.com', 'https://x', '/\\evil', undefined]) expect(safePath(v)).toBe('/');
    for (const v of ['/api/auth/login/a0?returnTo=%2F', '/api']) expect(safePath(v)).toBe('/');
  });
});

describe('goToLogin', () => {
  it('opens the provider with one provider', async () => {
    const { assign } = stub('/tasks/12', one);
    await (await load()).goToLogin();
    expect(assign).toHaveBeenCalledWith('/api/auth/login/kc?returnTo=%2Ftasks%2F12%3Ftab%3Dspec');
  });

  it('opens the login page with two providers', async () => {
    const { assign } = stub('/tasks/12', two);
    await (await load()).goToLogin();
    expect(assign).toHaveBeenCalledWith('/login?returnTo=%2Ftasks%2F12%3Ftab%3Dspec');
  });

  it('does nothing on /login', async () => {
    const { assign, fetchMock } = stub('/login', one);
    await (await load()).goToLogin();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('starts one redirect for concurrent calls', async () => {
    const { assign, fetchMock } = stub('/', one);
    const { goToLogin } = await load();
    await Promise.all([goToLogin(), goToLogin(), goToLogin()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('throws with no provider and does not redirect', async () => {
    const { assign } = stub('/', []);
    await expect((await load()).goToLogin()).rejects.toThrow('no login provider');
    expect(assign).not.toHaveBeenCalled();
  });

  it('throws when the read fails', async () => {
    const { assign } = stub('/', {}, false);
    await expect((await load()).goToLogin()).rejects.toThrow('500');
    expect(assign).not.toHaveBeenCalled();
  });
});

describe('rights', () => {
  const none: MeDto = { mode: 'none', user: null, admin: true, repos: {} };
  const oidc = (role: 'viewer' | 'approver'): MeDto => ({
    mode: 'oidc',
    user: { providerId: 'kc', name: 'Ann', email: null },
    admin: false,
    repos: { 'o/r': role },
  });

  it('none mode gives all rights', async () => {
    const { canApprove, isAdmin, canRemoveComment } = await load();
    expect([canApprove(none, 'o/r'), isAdmin(none), canRemoveComment(none, 'o/r', false)]).toEqual([true, true, true]);
  });

  it('viewer', async () => {
    const { canApprove, isAdmin, canRemoveComment } = await load();
    const me = oidc('viewer');
    expect(canApprove(me, 'o/r')).toBe(false);
    expect(isAdmin(me)).toBe(false);
    expect(canRemoveComment(me, 'o/r', true)).toBe(true);
    expect(canRemoveComment(me, 'o/r', false)).toBe(false);
  });

  it('approver, unknown repository, and null', async () => {
    const { canApprove, isAdmin, canRemoveComment } = await load();
    expect(canApprove(oidc('approver'), 'o/r')).toBe(true);
    expect(canApprove(oidc('approver'), 'o/other')).toBe(false);
    expect([canApprove(null, 'o/r'), isAdmin(null), canRemoveComment(null, 'o/r', true)]).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe('usesApiTokens', () => {
  const me = (mode: MeDto['mode']): MeDto => ({ mode, user: null, admin: false, repos: {} });

  it('shows the API tokens only in the oidc mode', async () => {
    const { usesApiTokens } = await import('../src/auth');
    expect(usesApiTokens(me('oidc'))).toBe(true);
    expect(usesApiTokens(me('none'))).toBe(false);
    expect(usesApiTokens(null)).toBe(false);
  });
});
