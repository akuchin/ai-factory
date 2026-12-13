create table profiles (
  provider_id text not null,
  sub text not null,
  user_name text not null,
  email text,
  roles jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (provider_id, sub)
);

create table profile_subscriptions (
  provider_id text not null,
  sub text not null,
  repo text not null,
  primary key (provider_id, sub, repo),
  foreign key (provider_id, sub) references profiles (provider_id, sub) on delete cascade
);

create index profile_subscriptions_repo on profile_subscriptions (repo);

create table task_notifications (
  task_id bigint primary key references tasks (id) on delete cascade,
  reason text,
  updated_at timestamptz not null default now()
);
