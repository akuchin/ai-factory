import type { ProfileDto } from '@ai-factory/shared';
import { request } from './api';

export interface ProfileForm {
  email: string;
  repos: { repo: string; on: boolean }[];
}

export interface ProfileBody {
  email: string | null;
  repos: string[];
}

export type BellAction = 'none' | 'open-profile' | 'subscribe' | 'unsubscribe';

export interface BellState {
  subscribed: boolean;
  disabled: boolean;
  tooltip: string;
  action: BellAction;
}

const subscriptionPath = (repo: string) => `/api/profile/subscriptions/${encodeURIComponent(repo)}`;

export const getProfile = () => request<ProfileDto>('GET', '/api/profile');
export const saveProfile = (body: ProfileBody) => request<ProfileDto>('PUT', '/api/profile', body);
export const subscribe = (repo: string) => request<ProfileDto>('PUT', subscriptionPath(repo));
export const unsubscribe = (repo: string) => request<ProfileDto>('DELETE', subscriptionPath(repo));

export function profileForm(profile: ProfileDto): ProfileForm {
  return {
    email: profile.email ?? profile.defaultEmail ?? '',
    repos: profile.viewableRepos.map((repo) => ({
      repo,
      on: profile.repos.includes(repo),
    })),
  };
}

export function profileBody(form: ProfileForm): ProfileBody {
  return {
    email: form.email.trim() || null,
    repos: form.repos.filter((r) => r.on).map((r) => r.repo),
  };
}

export function bellState(profile: ProfileDto, repo: string): BellState {
  const subscribed = profile.repos.includes(repo);
  const base = `Email notifications for ${repo}`;
  if (!profile.emailEnabled) {
    return {
      subscribed,
      disabled: true,
      tooltip: 'Email notifications are off in factory.yaml',
      action: 'none',
    };
  }
  if (profile.email === null) {
    return {
      subscribed,
      disabled: false,
      tooltip: `${base}: set your email address on the Profile page`,
      action: 'open-profile',
    };
  }
  return {
    subscribed,
    disabled: false,
    tooltip: base,
    action: subscribed ? 'unsubscribe' : 'subscribe',
  };
}

export async function toggleBell(profile: ProfileDto, repo: string): Promise<ProfileDto | { navigate: string } | null> {
  const { action } = bellState(profile, repo);
  if (action === 'subscribe') return subscribe(repo);
  if (action === 'unsubscribe') return unsubscribe(repo);
  if (action === 'open-profile') return { navigate: '/profile' };
  return null;
}
