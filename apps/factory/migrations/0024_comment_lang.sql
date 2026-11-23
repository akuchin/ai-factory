-- Up Migration
alter table spec_comments
  add column lang text null;

update spec_comments set lang = 'ru' where body_original is not null;
