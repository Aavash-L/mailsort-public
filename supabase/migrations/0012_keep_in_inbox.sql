-- Some people do not want their inbox emptied. Filing mail into a folder and
-- taking it out of the inbox are two different wishes, and until now they were
-- the same action: every sort dropped INBOX.
--
-- Gmail can hold both — a label is a tag, not a location — so a message can be
-- filed and still sit in the inbox. Outlook cannot: a folder is where the
-- message lives, and moving it out of the inbox is the move. The column is
-- honoured for Gmail and the UI explains the difference rather than offering
-- a switch that quietly does nothing.
alter table public.mailboxes
  add column if not exists keep_in_inbox boolean not null default false;

comment on column public.mailboxes.keep_in_inbox is
  'Gmail only: label sorted mail but leave it in the inbox instead of archiving it.';
