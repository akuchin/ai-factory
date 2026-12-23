import type { MeDto } from '@ai-factory/shared';
import { flushPromises } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import UserMenu from '../../src/components/UserMenu.vue';
import { button, person, serve, show } from './app';

const linksOf = async (me: MeDto | null) => {
  serve({});
  await show(UserMenu, { me, temporalUi: null });
  button(/^Menu/).dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
  await flushPromises();
  return [...document.querySelectorAll('[role=menu] a')].map((a) => a.getAttribute('href'));
};

const noLogin = (admin: boolean): MeDto => ({ mode: 'none', user: null, admin, repos: {} });

describe('the user menu', () => {
  it.each([
    ['a user', person('approver'), ['/profile', '/tokens']],
    ['an admin', person('viewer', true), ['/profile', '/settings', '/tokens']],
    ['a factory with no login', noLogin(true), ['/profile', '/settings']],
    ['a person before the rights are known', null, ['/profile']],
  ] as [string, MeDto | null, string[]][])('gives %s only the permitted pages', async (_name, me, links) => {
    expect(await linksOf(me)).toEqual(links);
  });
});
