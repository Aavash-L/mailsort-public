-- =====================================================================
-- Mailsort :: 0009 a lifetime allowance for the free plan
--
-- A monthly free allowance is not a trial, it is a free product: it refills
-- every month and a light mailbox never has a reason to pay. A lifetime count
-- makes Free what it should be — enough to watch it work on your own mail,
-- once.
--
-- Tracked as its own column rather than counting email_decisions, so the
-- number survives a mailbox being disconnected and reconnected.
-- =====================================================================

alter table public.billing
  add column emails_sorted_lifetime int not null default 0;

comment on column public.billing.emails_sorted_lifetime is
  'Never reset. Backs the free plan''s one-time allowance.';

-- Seed it from what each org has already sorted, so nobody mid-flight gets a
-- fresh allowance they had not earned.
update public.billing b
set emails_sorted_lifetime = coalesce((
  select count(*) from public.email_decisions d
  where d.org_id = b.org_id and d.status in ('applied', 'review')
), 0);
