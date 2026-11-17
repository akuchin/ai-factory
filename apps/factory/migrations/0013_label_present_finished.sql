-- A merged PR closes the issue, and the poller read the closed issue as a removed label. This clears the wrong mark.
-- Up Migration
update tasks set label_present = true
where label_present = false and state in ('pr_ready', 'pr_closed', 'merged', 'cancelled');
