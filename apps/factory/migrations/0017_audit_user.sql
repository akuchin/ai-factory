-- Up Migration
alter table tasks
  add column approved_spec_user_provider text,
  add column approved_spec_user_sub text,
  add column approved_spec_user_name text;
alter table spec_comments
  add column author_provider text,
  add column author_sub text;
