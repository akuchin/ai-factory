create table environment_checks (
  repo text primary key references repositories (repo) on delete cascade,
  state text not null,
  report jsonb not null,
  started_at timestamptz not null,
  finished_at timestamptz
);

create table baseline_checks (
  repo text not null references repositories (repo) on delete cascade,
  base_sha text not null,
  passed boolean not null,
  findings jsonb not null,
  log_tail jsonb not null,
  seconds integer not null,
  checked_at timestamptz not null,
  primary key (repo, base_sha)
);
