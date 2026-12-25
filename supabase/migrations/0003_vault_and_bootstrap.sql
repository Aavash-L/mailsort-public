-- =====================================================================
-- Mailsort :: 0003 vault wrappers + new-user bootstrap
-- =====================================================================

-- ---------------------------------------------------------------------
-- Vault wrappers.
-- PostgREST only exposes `public`, so these thin functions are how the
-- server reaches Vault. Execute is granted to service_role and nobody else,
-- which means a leaked anon key cannot read a single refresh token.
-- ---------------------------------------------------------------------
create or replace function public.vault_store_secret(
  p_secret text,
  p_name   text,
  p_description text default ''
) returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  select vault.create_secret(p_secret, p_name, p_description) into v_id;
  return v_id;
end $$;

create or replace function public.vault_update_secret(
  p_id     uuid,
  p_secret text
) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform vault.update_secret(p_id, p_secret);
end $$;

create or replace function public.vault_read_secret(p_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_secret text;
begin
  select decrypted_secret into v_secret
  from vault.decrypted_secrets where id = p_id;
  return v_secret;
end $$;

create or replace function public.vault_delete_secret(p_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  delete from vault.secrets where id = p_id;
end $$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'public.vault_store_secret(text,text,text)',
    'public.vault_update_secret(uuid,text)',
    'public.vault_read_secret(uuid)',
    'public.vault_delete_secret(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- slug helper
-- ---------------------------------------------------------------------
create or replace function public.generate_org_slug(p_seed text)
returns text
language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  base      text;
  candidate text;
  n         int := 0;
begin
  base := regexp_replace(lower(coalesce(nullif(trim(p_seed), ''), 'workspace')),
                         '[^a-z0-9]+', '-', 'g');
  base := trim(both '-' from base);
  if base = '' then base := 'workspace'; end if;
  base := left(base, 32);

  candidate := base;
  while exists (select 1 from public.orgs o where o.slug = candidate) loop
    n := n + 1;
    candidate := base || '-' || n::text;
  end loop;
  return candidate;
end $$;

-- ---------------------------------------------------------------------
-- Bootstrap: every new auth user gets a profile, a personal org of one,
-- an owner membership, and a free billing row.
-- ---------------------------------------------------------------------
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_email     text;
  v_name      text;
  v_avatar    text;
  v_org_id    uuid;
  v_local     text;
begin
  v_email  := coalesce(new.email, new.raw_user_meta_data->>'email');
  v_name   := coalesce(new.raw_user_meta_data->>'full_name',
                       new.raw_user_meta_data->>'name',
                       split_part(coalesce(v_email, 'there'), '@', 1));
  v_avatar := coalesce(new.raw_user_meta_data->>'avatar_url',
                       new.raw_user_meta_data->>'picture');
  v_local  := split_part(coalesce(v_email, 'workspace'), '@', 1);

  insert into public.users (id, email, full_name, avatar_url)
  values (new.id, coalesce(v_email, new.id::text || '@placeholder.invalid'), v_name, v_avatar)
  on conflict (id) do update
    set email      = excluded.email,
        full_name  = coalesce(public.users.full_name, excluded.full_name),
        avatar_url = coalesce(excluded.avatar_url, public.users.avatar_url);

  insert into public.orgs (name, slug, kind, is_personal)
  values (v_name, public.generate_org_slug(v_local), 'personal', true)
  returning id into v_org_id;

  insert into public.memberships (org_id, user_id, role)
  values (v_org_id, new.id, 'owner');

  insert into public.billing (org_id, plan) values (v_org_id, 'free');

  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- ---------------------------------------------------------------------
-- Full data deletion. Called by the "Disconnect and delete all my data"
-- button; purges Vault secrets first so nothing is orphaned.
-- ---------------------------------------------------------------------
create or replace function public.purge_mailbox_secrets(p_mailbox_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare t record;
begin
  for t in select refresh_token_secret_id, access_token_secret_id
           from public.oauth_tokens where mailbox_id = p_mailbox_id
  loop
    if t.refresh_token_secret_id is not null then
      delete from vault.secrets where id = t.refresh_token_secret_id;
    end if;
    if t.access_token_secret_id is not null then
      delete from vault.secrets where id = t.access_token_secret_id;
    end if;
  end loop;
  delete from public.oauth_tokens where mailbox_id = p_mailbox_id;
end $$;

create or replace function public.purge_org(p_org_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare mb record;
begin
  for mb in select id from public.mailboxes where org_id = p_org_id loop
    perform public.purge_mailbox_secrets(mb.id);
  end loop;
  -- everything else cascades from orgs
  delete from public.orgs where id = p_org_id;
end $$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'public.purge_mailbox_secrets(uuid)',
    'public.purge_org(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;
