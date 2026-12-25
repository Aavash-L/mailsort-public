-- Tell the two kinds of catch-up apart.
--
-- 'initial' is the one that runs when a mailbox is set up: it sees mail that
-- has never been looked at. 'resort' is the button somebody presses after
-- making new folders, and it reconsiders the mail an earlier pass decided
-- nothing fitted. The distinction has to survive between Inngest steps, so
-- it lives on the job row rather than in the call that started it.
--
-- Idempotent, like every migration here.

do $$
begin
  if not exists (select 1 from pg_type where typname = 'backfill_mode') then
    create type public.backfill_mode as enum ('initial', 'resort');
  end if;
end $$;

alter table public.backfill_jobs
  add column if not exists mode public.backfill_mode not null default 'initial';

comment on column public.backfill_jobs.mode is
  'initial = first pass over a new mailbox; resort = user asked for the inbox '
  'to be filed again, which reopens messages previously decided as skipped.';

-- The Data API grant is already in place for this table (it predates the
-- 30 October 2026 change), so adding a column needs no new grant.
