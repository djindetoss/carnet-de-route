-- Domicile des agents (point de départ / d'arrivée possible d'une tournée).
-- Donnée personnelle : visible uniquement par l'agent lui-même et par les administrateurs
-- (table séparée car les profils sont lisibles par toute l'équipe).
create table if not exists public.agent_homes (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  label      text not null,
  lat        double precision not null,
  lon        double precision not null,
  updated_at timestamptz not null default now()
);

alter table public.agent_homes enable row level security;
drop policy if exists "homes: soi-même ou admin" on public.agent_homes;
create policy "homes: soi-même ou admin" on public.agent_homes for all to authenticated
  using (user_id = (select auth.uid()) or public.is_admin())
  with check (user_id = (select auth.uid()) or public.is_admin());
