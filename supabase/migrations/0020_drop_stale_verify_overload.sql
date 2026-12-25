-- 0019 added p_purpose with a default, which does not replace a function —
-- it creates a second one. Two candidates left PostgREST unable to choose,
-- and every call by the old three-argument shape failed with PGRST203
-- ("could not choose the best candidate function").
--
-- `create or replace` only replaces when the argument types match exactly.
-- Adding a parameter, even a defaulted one, is a new function and the old one
-- has to be dropped by its own signature.
drop function if exists public.verify_email_code(uuid, text, int);
