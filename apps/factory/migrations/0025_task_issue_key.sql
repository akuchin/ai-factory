-- Up Migration
alter table tasks
  add column tracker text not null default 'github' check (tracker in ('github', 'jira')),
  add column issue_key text;

update tasks set issue_key = issue_number::text;

alter table tasks
  alter column issue_key set not null,
  alter column issue_number drop not null,
  add constraint tasks_tracker_issue_number check ((tracker = 'github') = (issue_number is not null));

alter table tasks drop constraint tasks_repo_issue_story_key;
alter table tasks add constraint tasks_repo_tracker_key_story unique (repo, tracker, issue_key, story_key);
