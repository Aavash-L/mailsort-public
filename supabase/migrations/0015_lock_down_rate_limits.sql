-- Supabase grants anon and authenticated EXECUTE on every new function and
-- ALL on every new table by default. `revoke ... from public` does not touch
-- an explicit grant to a named role, so 0013 and 0014 left both wide open.
--
-- That is not theoretical. sweep_rate_limits deletes the counters, so anyone
-- holding the publishable key — which ships to the browser — could have wiped
-- the rate limiter and then called the model endpoints freely.
-- increment_ai_requests could have burned another org's allowance outright.
-- All three are SECURITY DEFINER, so the caller's own permissions never came
-- into it.

revoke all on public.rate_limits from anon, authenticated;

revoke execute on function public.consume_rate_limit(text, int, int)
  from anon, authenticated;
revoke execute on function public.sweep_rate_limits()
  from anon, authenticated;
revoke execute on function public.increment_ai_requests(uuid, int)
  from anon, authenticated;
