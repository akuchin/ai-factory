-- Up Migration
alter table tasks
  add column pr_conflict_base text null;
