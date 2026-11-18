-- merged_sha: the commit on the epic branch of a story that the factory merged with no PR.
-- Up Migration
alter table tasks add column merged_sha text;
