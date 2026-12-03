-- Front page: visitor counter, day notes, newsletter sign-up.
-- Applied to the live database 3 Dec 2026.

-- One row per person through the door, rather than a count column: two iPads
-- incrementing a shared counter would be last-writer-wins and lose taps, and
-- rows cannot collide. Gives time-of-day patterns for free, and undo is just
-- deleting the most recent row.
create table if not exists public.visits (
  id uuid primary key default gen_random_uuid(),
  at_ms bigint not null, day date not null, studio text not null,
  steward_email text, created_at timestamptz not null default now()
);
create index if not exists visits_day_idx on public.visits (day, studio);

-- kind separates an actionable request from an observation; done closes it.
create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  at_ms bigint not null, day date not null, studio text,
  body text not null, kind text not null default 'note',
  done boolean not null default false, steward_email text,
  created_at timestamptz not null default now()
);
create index if not exists notes_at_idx on public.notes (at_ms desc);

-- Newsletter lives on customers, not a list of its own, so one person is one
-- row whether they bought something, signed up, or both. newsletter_at doubles
-- as the consent timestamp, which is what the Spam Act asks you to show.
alter table public.customers add column if not exists newsletter    boolean not null default false;
alter table public.customers add column if not exists newsletter_at timestamptz;
alter table public.customers add column if not exists source        text;

alter table public.visits enable row level security;
alter table public.notes  enable row level security;
do $$
declare t text;
begin
  foreach t in array array['visits','notes'] loop
    execute format('drop policy if exists %I_read  on public.%I', t, t);
    execute format('drop policy if exists %I_write on public.%I', t, t);
    execute format('create policy %I_read on public.%I for select to authenticated using (public.is_steward())', t, t);
    execute format('create policy %I_write on public.%I for all to authenticated using (public.is_steward()) with check (public.is_steward())', t, t);
    begin execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null; end;
  end loop;
end $$;
