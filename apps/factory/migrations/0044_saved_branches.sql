-- The durable copy of each task branch. The bundle is in the object store.
-- bundle_sha256: null when GitHub has all commits of the branch.
create table saved_branches (
  repo text not null,
  branch text not null,
  sha text not null,
  bundle_sha256 text,
  updated_at timestamptz not null default now(),
  primary key (repo, branch)
);
