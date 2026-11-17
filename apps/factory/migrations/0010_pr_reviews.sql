-- The reaction to a "Request changes" review of the PR.
-- tasks.pr_review_id: the last review that the workflow took. The poller takes only reviews with a larger ID.
-- pushed_sha: the commit of the last push of the factory. The next push refuses a remote branch at another commit.
-- Up Migration
alter table tasks
  add column pr_round integer not null default 0,
  add column pr_review_id bigint,
  add column pushed_sha text;
alter table task_repos
  add column pushed_sha text;
alter table runs
  add column pr_round integer not null default 0;

create table pr_reviews (
  task_id bigint not null references tasks (id),
  id bigint not null,
  pr_round integer not null,
  author text not null,
  body text not null,
  url text,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (task_id, id)
);

-- One row for each thread of a rework round. An open thread of an earlier review comes again in the next round.
create table pr_review_comments (
  task_id bigint not null references tasks (id),
  pr_round integer not null,
  id bigint not null,
  review_id bigint,
  path text,
  line integer,
  author text not null,
  body text not null,
  earlier boolean not null default false,
  reply text,
  reply_run_id uuid references runs (id),
  replied_at timestamptz,
  primary key (task_id, pr_round, id)
);
