-- =====================================================================
-- Mailsort :: 0010 org-wide rules are a Team feature
--
-- RLS decides *who* may write an org rule. This decides whether the org's
-- plan includes them at all. In the database rather than only the API,
-- because a rule inserted any other way would otherwise sidestep it.
-- =====================================================================

create or replace function public.enforce_org_rule_plan()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_plan billing_plan;
begin
  if new.scope <> 'org' then
    return new;
  end if;

  select plan into v_plan from public.billing where org_id = new.org_id;

  if v_plan is null or v_plan not in ('team', 'enterprise') then
    raise exception 'Rules that apply across a whole team are on the Team plan'
      using errcode = 'check_violation';
  end if;

  return new;
end $$;

drop trigger if exists rules_enforce_org_plan on public.rules;
create trigger rules_enforce_org_plan
  before insert or update on public.rules
  for each row execute function public.enforce_org_rule_plan();
