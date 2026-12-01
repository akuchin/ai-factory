create table api_tokens (
  id uuid primary key,
  provider_id text not null,
  sub text not null,
  user_name text not null,
  name text not null,
  prefix text not null,
  secret_hash text not null unique,
  repos text[] not null,
  roles jsonb not null,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  last_used_at timestamptz
);
create index api_tokens_owner on api_tokens (provider_id, sub);
