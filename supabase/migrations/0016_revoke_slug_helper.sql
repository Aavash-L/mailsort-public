-- generate_org_slug is an internal helper: the signup trigger and
-- create_team_org call it, and both are SECURITY DEFINER running as postgres,
-- so neither needs the caller to hold the grant.
--
-- Left reachable it is a quiet enumeration oracle — ask for a slug, learn
-- from the suffix whether an organisation of that name already exists.
revoke execute on function public.generate_org_slug(text) from anon, authenticated;
