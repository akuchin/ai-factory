create table screenshot_uploads (
  repo text not null,
  sha256 text not null,
  url text not null,
  created_at timestamptz not null default now(),
  primary key (repo, sha256)
);
