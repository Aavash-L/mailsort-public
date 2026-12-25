-- Moving the AI counters has to be atomic: two requests arriving together
-- would otherwise read the same number and write the same number, and the
-- allowance would drift in the spender's favour.
--
-- Both counters move at once. Which of them binds is the plan's business —
-- free spends a lifetime total, paid spends a monthly one — and the caller
-- should not have to know which.
create or replace function public.increment_ai_requests(
  p_org_id uuid,
  p_delta  int default 1
)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  update public.billing
     set ai_requests_in_period = greatest(0, ai_requests_in_period + p_delta),
         ai_requests_lifetime  = greatest(0, ai_requests_lifetime  + p_delta),
         updated_at = now()
   where org_id = p_org_id;
$$;

revoke execute on function public.increment_ai_requests(uuid, int) from public;
grant  execute on function public.increment_ai_requests(uuid, int) to service_role;
