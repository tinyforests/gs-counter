-- Add Mont Albert Counter staff login. Apply in the connected Supabase SQL Editor.
-- Idempotent; preserves any existing role/name for this email.
insert into public.stewards (email, name, role)
values ('montalbert@gardenerandson.com', 'Mont Albert', 'steward')
on conflict (email) do nothing;
