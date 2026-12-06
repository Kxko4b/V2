-- Owner-managed shortcuts for exact actions and a 10-hour temporary allow-all mode.
-- The Edge Function uses its server-only service role; the owner dashboard is
-- restricted to the authenticated owner by RLS.

create table if not exists public.kxko_permission_rules (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  action_hash text not null check (char_length(action_hash) between 1 and 200),
  action jsonb not null,
  summary text not null default 'Always allow this exact action'
    check (char_length(summary) between 1 and 500),
  created_at timestamptz not null default now(),
  unique (owner_id, action_hash)
);

create index if not exists kxko_permission_rules_owner_created
  on public.kxko_permission_rules(owner_id, created_at desc);

alter table public.kxko_permission_rules enable row level security;

drop policy if exists kxko_permission_rules_owner_read on public.kxko_permission_rules;
create policy kxko_permission_rules_owner_read
  on public.kxko_permission_rules for select to authenticated
  using ((select auth.uid()) is not null and (select auth.uid()) = owner_id);

drop policy if exists kxko_permission_rules_owner_insert on public.kxko_permission_rules;
create policy kxko_permission_rules_owner_insert
  on public.kxko_permission_rules for insert to authenticated
  with check ((select auth.uid()) is not null and (select auth.uid()) = owner_id);

drop policy if exists kxko_permission_rules_owner_delete on public.kxko_permission_rules;
create policy kxko_permission_rules_owner_delete
  on public.kxko_permission_rules for delete to authenticated
  using ((select auth.uid()) is not null and (select auth.uid()) = owner_id);

grant select, insert, delete on public.kxko_permission_rules to authenticated;
grant all on public.kxko_permission_rules to service_role;

create table if not exists public.kxko_permission_mode (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  allow_until timestamptz not null,
  updated_at timestamptz not null default now()
);

alter table public.kxko_permission_mode enable row level security;

drop policy if exists kxko_permission_mode_owner_read on public.kxko_permission_mode;
create policy kxko_permission_mode_owner_read
  on public.kxko_permission_mode for select to authenticated
  using ((select auth.uid()) is not null and (select auth.uid()) = owner_id);

drop policy if exists kxko_permission_mode_owner_insert on public.kxko_permission_mode;
create policy kxko_permission_mode_owner_insert
  on public.kxko_permission_mode for insert to authenticated
  with check ((select auth.uid()) is not null and (select auth.uid()) = owner_id);

drop policy if exists kxko_permission_mode_owner_update on public.kxko_permission_mode;
create policy kxko_permission_mode_owner_update
  on public.kxko_permission_mode for update to authenticated
  using ((select auth.uid()) is not null and (select auth.uid()) = owner_id)
  with check ((select auth.uid()) is not null and (select auth.uid()) = owner_id);

grant select, insert, update on public.kxko_permission_mode to authenticated;
grant all on public.kxko_permission_mode to service_role;
