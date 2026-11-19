-- Up Migration
-- null: a task from before this migration. It uses the current configuration.
alter table tasks
  add column github_write boolean,
  add column git_author jsonb;
