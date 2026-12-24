create table if not exists public.memex_vaults (
  user_id uuid primary key references auth.users (id) on delete cascade,
  revision bigint not null default 1,
  version smallint not null,
  kdf text not null,
  iterations integer not null,
  salt text not null,
  iv text not null,
  ciphertext text not null,
  updated_at timestamptz not null default now()
);

alter table public.memex_vaults
  add column if not exists revision bigint not null default 1;

alter table public.memex_vaults enable row level security;

drop policy if exists "Users can read their own Memex vault" on public.memex_vaults;
create policy "Users can read their own Memex vault"
  on public.memex_vaults for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can create their own Memex vault" on public.memex_vaults;
create policy "Users can create their own Memex vault"
  on public.memex_vaults for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own Memex vault" on public.memex_vaults;
create policy "Users can update their own Memex vault"
  on public.memex_vaults for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

insert into storage.buckets (id, name, public)
values ('memex-recordings', 'memex-recordings', false)
on conflict (id) do update set public = false;

drop policy if exists "Users can read their own Memex recordings" on storage.objects;
create policy "Users can read their own Memex recordings"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'memex-recordings'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Users can upload their own Memex recordings" on storage.objects;
create policy "Users can upload their own Memex recordings"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'memex-recordings'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Users can update their own Memex recordings" on storage.objects;
create policy "Users can update their own Memex recordings"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'memex-recordings'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'memex-recordings'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Users can delete their own Memex vault" on public.memex_vaults;
create policy "Users can delete their own Memex vault"
  on public.memex_vaults for delete to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can delete their own Memex recordings" on storage.objects;
create policy "Users can delete their own Memex recordings"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'memex-recordings'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
