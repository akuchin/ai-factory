alter table tasks add column base_branch_initialized boolean not null default true;
alter table tasks alter column base_branch_initialized set default false;
