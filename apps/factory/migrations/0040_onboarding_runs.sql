create table onboarding_runs (
  repo text primary key references repositories (repo) on delete cascade,
  state text not null,
  report jsonb not null,
  files jsonb not null,
  started_at timestamptz not null,
  finished_at timestamptz
);
