alter table tasks add column branch_prefix text not null default 'factory';
alter table tasks alter column branch_prefix drop default;
