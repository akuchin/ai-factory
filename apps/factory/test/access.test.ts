import { describe, expect, it } from 'vitest';
import { authMode, can, NONE_USER, rolesFrom, type User } from '../src/access/access';

describe('rolesFrom', () => {
  it('reads a top-level claim', () => {
    expect(rolesFrom({ roles: ['a', 'b'] }, ['roles'])).toEqual(['a', 'b']);
  });

  it('reads a path and joins realm and client roles without duplicates', () => {
    const claims = { realm_access: { roles: ['a', 'b'] }, resource_access: { 'ai-factory': { roles: ['b', 'c'] } } };
    expect(
      rolesFrom(claims, [
        ['realm_access', 'roles'],
        ['resource_access', 'ai-factory', 'roles'],
      ]),
    ).toEqual(['a', 'b', 'c']);
  });

  it('does not split a claim name with dots', () => {
    expect(
      rolesFrom({ 'https://ai-factory/roles': ['x'], https: { 'ai-factory/roles': ['y'] } }, [
        'https://ai-factory/roles',
      ]),
    ).toEqual(['x']);
    expect(rolesFrom({ 'a.b': ['x'], a: { b: ['y'] } }, ['a.b'])).toEqual(['x']);
  });

  it('gives no roles for a missing place or a wrong value', () => {
    expect(rolesFrom({}, ['roles'])).toEqual([]);
    expect(rolesFrom(null, ['roles'])).toEqual([]);
    expect(rolesFrom({ roles: 5 }, ['roles'])).toEqual([]);
    expect(rolesFrom({ a: ['x'] }, [['a', 'b']])).toEqual([]);
    expect(rolesFrom({ a: 'x' }, [['a', 'b']])).toEqual([]);
  });

  it('accepts a string as one role and ignores other items of a list', () => {
    expect(rolesFrom({ roles: 'admin' }, ['roles'])).toEqual(['admin']);
    expect(rolesFrom({ roles: ['a', 1, '', null, 'b'] }, ['roles'])).toEqual(['a', 'b']);
  });
});

describe('can', () => {
  const config = {
    admins: ['root'],
    repositories: [
      { repo: 'org/one', access: { viewers: ['reader'], approvers: ['lead'] } },
      { repo: 'org/two', access: { viewers: [], approvers: [] } },
    ],
  } as unknown as Parameters<typeof can>[3];
  const user = (roles: string[], providerId = 'kc'): User => ({ providerId, sub: 's', name: 'n', email: null, roles });

  it('lets a viewer view only', () => {
    expect(can(user(['reader']), 'view', 'org/one', config)).toBe(true);
    expect(can(user(['reader']), 'approve', 'org/one', config)).toBe(false);
    expect(can(user(['reader']), 'view', 'org/two', config)).toBe(false);
  });

  it('lets an approver view and approve', () => {
    expect(can(user(['lead']), 'view', 'org/one', config)).toBe(true);
    expect(can(user(['lead']), 'approve', 'org/one', config)).toBe(true);
    expect(can(user(['lead']), 'admin', null, config)).toBe(false);
  });

  it('gives an admin all rights, also on an unknown repository', () => {
    for (const action of ['view', 'approve', 'admin'] as const) {
      expect(can(user(['root']), action, 'org/one', config)).toBe(true);
      expect(can(user(['root']), action, 'org/unknown', config)).toBe(true);
      expect(can(user(['root']), action, null, config)).toBe(true);
    }
  });

  it('gives no rights without a role, on an unknown repository, or for factory-wide view', () => {
    expect(can(user([]), 'view', 'org/one', config)).toBe(false);
    expect(can(user(['lead']), 'view', 'org/unknown', config)).toBe(false);
    expect(can(user(['lead']), 'view', null, config)).toBe(false);
    expect(can(user(['reader']), 'admin', 'org/one', config)).toBe(false);
  });

  it('ignores the provider', () => {
    expect(can(user(['lead'], 'kc'), 'approve', 'org/one', config)).toBe(true);
    expect(can(user(['lead'], 'auth0'), 'approve', 'org/one', config)).toBe(true);
  });

  it('gives the none user all rights', () => {
    expect(can(NONE_USER, 'admin', null, config)).toBe(true);
    expect(can(NONE_USER, 'approve', 'org/unknown', config)).toBe(true);
  });

  it('finds the mode from the provider list', () => {
    expect(authMode({ authProviders: [] })).toBe('none');
    expect(authMode({ authProviders: [{}] as never })).toBe('oidc');
  });
});
