-- Private, owner-scoped storage for Kxko-generated screenshots and renders.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'kxko-artifacts',
  'kxko-artifacts',
  false,
  20971520,
  array['image/png','image/jpeg','image/webp']
)
on conflict (id) do update
set public = false,
    file_size_limit = 20971520,
    allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.kxko_artifacts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  activity_id uuid references public.kxko_activities(id) on delete set null,
  bucket_id text not null default 'kxko-artifacts' check (bucket_id = 'kxko-artifacts'),
  object_path text not null,
  file_name text not null,
  mime_type text not null check (mime_type in ('image/png','image/jpeg','image/webp')),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 20971520),
  title text not null default '',
  description text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique(bucket_id, object_path)
);

create index if not exists kxko_artifacts_owner_created_idx
  on public.kxko_artifacts(owner_id, created_at desc);

alter table public.kxko_artifacts enable row level security;

drop policy if exists "Owners can read their Kxko artifacts" on public.kxko_artifacts;
create policy "Owners can read their Kxko artifacts"
  on public.kxko_artifacts for select
  to authenticated
  using (owner_id = auth.uid());

drop policy if exists "Owners can read their Kxko artifact objects" on storage.objects;
create policy "Owners can read their Kxko artifact objects"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'kxko-artifacts'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'kxko_artifacts'
  ) then
    alter publication supabase_realtime add table public.kxko_artifacts;
  end if;
end $$;
