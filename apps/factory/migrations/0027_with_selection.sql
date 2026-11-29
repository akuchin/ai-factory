-- Up Migration
alter table spec_versions add column repos jsonb;
alter table tasks add column with_repos jsonb;
