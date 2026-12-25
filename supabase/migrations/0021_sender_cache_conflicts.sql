-- A sender is only a useful signal when their mail consistently belongs in
-- one place. Plenty do not: a forwarding address, a self-forward, a mailing
-- list relay, a platform that sends receipts and job alerts from the same
-- envelope. For those the sender says nothing, and trusting it turns the
-- classifier off — everything from that address lands wherever the first
-- message happened to go.
--
-- Seen on a real mailbox: every message arrived self-forwarded from one
-- address, the cache learned that address once, and a philosophy newsletter
-- was filed under Job Search. The model had judged it correctly and been
-- overruled.
alter table public.sender_cache
  add column if not exists conflicted boolean not null default false;

comment on column public.sender_cache.conflicted is
  'Set when this sender has been filed to more than one folder. The cache is '
  'then skipped for them and every message goes to the classifier instead.';

-- Any sender already filed to more than one folder is, by definition, one of
-- these. Mark them from the history we already have.
update public.sender_cache sc
   set conflicted = true
  from (
    select mailbox_id, sender_email
      from public.email_decisions
     where status = 'applied' and to_folder_path is not null
     group by mailbox_id, sender_email
    having count(distinct to_folder_path) > 1
  ) conflicting
 where sc.mailbox_id = conflicting.mailbox_id
   and sc.sender_email = conflicting.sender_email;
