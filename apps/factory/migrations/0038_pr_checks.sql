alter table tasks add column pr_checks_failed text[];
alter table pr_rounds add column kind text not null default 'review';
alter table pr_rounds add column ci_failed text[];
