-- The GitHub access of a repository: "token <variable>" or "app <name>".
-- Up Migration
alter table repositories rename column token_env to auth;
update repositories set auth = 'token ' || auth;
