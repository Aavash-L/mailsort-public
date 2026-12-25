-- Some people want new mail to stay put until they have seen it, and only
-- then be filed. With this on, an unread message is left in the inbox with no
-- decision recorded, so the change the provider reports when it is opened
-- (Gmail: UNREAD removed; Graph: message updated) brings it back to the
-- sorter. A message the person has already moved themselves is left alone.
alter table public.mailboxes
  add column if not exists sort_after_read boolean not null default false;

comment on column public.mailboxes.sort_after_read is
  'Only file a message once it has been read and is still in the inbox.';
