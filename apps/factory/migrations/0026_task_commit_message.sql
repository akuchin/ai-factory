-- Up Migration
alter table tasks add column commit_message jsonb;
