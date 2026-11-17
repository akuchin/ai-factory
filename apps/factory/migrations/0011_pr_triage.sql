-- The triage of a PR review: the kind of each remark and the route of each PR round.
-- kind: code, test, spec, or no_change. null: the triage did not classify the remark.
-- route: spec, code, or reply. null: the triage of the round did not end yet.
-- override: "factory: spec" or "factory: code" in the text of a review of the round.
-- Up Migration
alter table pr_reviews
  add column kind text,
  add column kind_reason text;
alter table pr_review_comments
  add column kind text,
  add column kind_reason text;

create table pr_rounds (
  task_id bigint not null references tasks (id),
  pr_round integer not null,
  override text,
  route text,
  triage_run_id uuid references runs (id),
  created_at timestamptz not null default now(),
  primary key (task_id, pr_round)
);
