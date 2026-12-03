-- Who recorded each sale, by email. Applied to the live database 3 Dec 2026.
--
-- steward_id holds an auth.users uuid, and the page's anon client cannot read
-- auth.users, so it had no way to turn that id into a name. Denormalising the
-- email onto the row matches how sales already store the customer's name and
-- the line items, and it survives a steward later being removed from the
-- allow list.
--
-- Apply this BEFORE deploying the matching page code: backend.js maps
-- stewardEmail -> steward_email, and an insert naming a column that does not
-- exist fails, which would mean sales silently not recording.
alter table public.sales add column if not exists steward_email text;

update public.sales s
set steward_email = u.email
from auth.users u
where s.steward_id = u.id and s.steward_email is null;
