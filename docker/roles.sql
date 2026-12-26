-- Lets the auth and REST servers log in to the local database.
alter user authenticator with password 'postgres';
alter user supabase_auth_admin with password 'postgres';
