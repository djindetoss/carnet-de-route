-- =====================================================================
-- Carnet de route — gestion des tournées
-- Schéma Supabase (PostgreSQL) : à exécuter une fois dans SQL Editor.
-- =====================================================================

-- ---------- Profils (1 ligne par utilisateur Supabase Auth) ----------
create table if not exists public.profiles (
  id          uuid primary key references auth.users on delete cascade,
  email       text,
  full_name   text not null default '',
  role        text not null default 'agent' check (role in ('admin', 'agent')),
  vehicle     text not null default '',
  fiscal_hp   int  not null default 5 check (fiscal_hp between 1 and 20),
  electric    boolean not null default false,
  active      boolean not null default true,
  status      text not null default 'invited' check (status in ('invited', 'active')),
  created_at  timestamptz not null default now()
);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and active);
$$;

-- Création automatique du profil. Le rôle n'est JAMAIS lu dans les métadonnées
-- saisies par l'utilisateur : le tout premier compte devient admin, les suivants agents.
-- (La fonction d'invitation ajuste ensuite le rôle avec la clé de service.)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    case when exists (select 1 from public.profiles) then 'agent' else 'admin' end
  );
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Passage « invité » → « actif » à la première connexion.
create or replace function public.handle_user_confirmed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.last_sign_in_at is not null and old.last_sign_in_at is null then
    update public.profiles set status = 'active' where id = new.id;
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_signed_in on auth.users;
create trigger on_auth_user_signed_in after update of last_sign_in_at on auth.users
  for each row execute function public.handle_user_confirmed();

-- Un agent ne peut modifier que son nom (pas son rôle, son véhicule ni ses CV,
-- qui conditionnent le remboursement).
create or replace function public.guard_profile_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.role := old.role; new.active := old.active; new.fiscal_hp := old.fiscal_hp;
    new.electric := old.electric; new.vehicle := old.vehicle; new.email := old.email; new.status := old.status;
  end if;
  return new;
end $$;

drop trigger if exists guard_profile on public.profiles;
create trigger guard_profile before update on public.profiles
  for each row execute function public.guard_profile_update();

alter table public.profiles enable row level security;
drop policy if exists "profiles: lecture équipe" on public.profiles;
create policy "profiles: lecture équipe" on public.profiles for select to authenticated using (true);
drop policy if exists "profiles: maj soi-même ou admin" on public.profiles;
create policy "profiles: maj soi-même ou admin" on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());

-- ---------- Paramètres de l'étude (ligne unique) ----------
create table if not exists public.settings (
  id           int primary key default 1 check (id = 1),
  office_name  text,
  office_title text,
  office_label text,
  office_lat   double precision,
  office_lon   double precision,
  bareme       jsonb,
  updated_at   timestamptz default now()
);
insert into public.settings (id, office_name, office_title, office_label, office_lat, office_lon, bareme)
values (1, 'Maître Rokia ADJAGBA', 'Commissaire de Justice',
  '867 Avenue de la République 59700 Marcq-en-Barœul', 50.659625, 3.092263, '{
  "label": "Barème fiscal voitures (BOFiP)", "year": 2025, "electric_bonus": 0.2,
  "rows": [
    {"cv": 3, "a1": 0.529, "a2": 0.316, "b2": 1065, "a3": 0.370},
    {"cv": 4, "a1": 0.606, "a2": 0.340, "b2": 1330, "a3": 0.407},
    {"cv": 5, "a1": 0.636, "a2": 0.357, "b2": 1395, "a3": 0.427},
    {"cv": 6, "a1": 0.665, "a2": 0.374, "b2": 1457, "a3": 0.447},
    {"cv": 7, "a1": 0.697, "a2": 0.394, "b2": 1515, "a3": 0.470}
  ]}'::jsonb)
on conflict (id) do nothing;

alter table public.settings enable row level security;
drop policy if exists "settings: lecture" on public.settings;
create policy "settings: lecture" on public.settings for select to authenticated using (true);
drop policy if exists "settings: admin" on public.settings;
create policy "settings: admin" on public.settings for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- ---------- Tournées ----------
create table if not exists public.tours (
  id              uuid primary key default gen_random_uuid(),
  agent_id        uuid not null references public.profiles(id),
  created_by      uuid references public.profiles(id),
  tour_date       date not null default current_date,
  status          text not null default 'planned' check (status in ('planned', 'in_progress', 'done')),
  options         jsonb not null default '{}'::jsonb,
  planned_km      numeric(8,2),
  planned_min     int,
  tracked_km      numeric(8,2),
  validated_km    numeric(8,2),
  validation_note text not null default '',
  validated_by    uuid references public.profiles(id),
  validated_at    timestamptz,
  route_geojson   jsonb,
  track           jsonb not null default '[]'::jsonb,   -- [[lat, lon, epoch_s, précision_m], ...]
  last_position   jsonb,
  stops_count     int not null default 0,
  stops_done      int not null default 0,
  started_at      timestamptz,
  ended_at        timestamptz,
  created_at      timestamptz not null default now()
);
create index if not exists tours_agent_date on public.tours (agent_id, tour_date);
create index if not exists tours_date on public.tours (tour_date);

-- Seul un admin peut valider le kilométrage ; une tournée terminée n'est plus modifiable par l'agent.
create or replace function public.guard_tour_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_admin() then
    if new.validated_km is distinct from old.validated_km then
      new.validated_by := auth.uid(); new.validated_at := now();
    end if;
    return new;
  end if;
  if old.status = 'done' then raise exception 'Tournée terminée : modification réservée à l''administration'; end if;
  new.validated_km := old.validated_km; new.validation_note := old.validation_note;
  new.validated_by := old.validated_by; new.validated_at := old.validated_at;
  new.agent_id := old.agent_id; new.created_by := old.created_by;
  return new;
end $$;

drop trigger if exists guard_tour on public.tours;
create trigger guard_tour before update on public.tours
  for each row execute function public.guard_tour_update();

alter table public.tours enable row level security;
drop policy if exists "tours: lecture" on public.tours;
create policy "tours: lecture" on public.tours for select to authenticated
  using (agent_id = auth.uid() or public.is_admin());
drop policy if exists "tours: création" on public.tours;
create policy "tours: création" on public.tours for insert to authenticated
  with check (public.is_admin() or (agent_id = auth.uid() and created_by = auth.uid()));
drop policy if exists "tours: maj" on public.tours;
create policy "tours: maj" on public.tours for update to authenticated
  using (agent_id = auth.uid() or public.is_admin()) with check (agent_id = auth.uid() or public.is_admin());
drop policy if exists "tours: suppression" on public.tours;
create policy "tours: suppression" on public.tours for delete to authenticated
  using (public.is_admin() or (agent_id = auth.uid() and status = 'planned'));

-- ---------- Adresses d'une tournée ----------
create table if not exists public.tour_stops (
  id          uuid primary key default gen_random_uuid(),
  tour_id     uuid not null references public.tours(id) on delete cascade,
  position    int not null,
  label       text not null,
  ref         text not null default '',
  lat         double precision not null,
  lon         double precision not null,
  status      text not null default 'pending' check (status in ('pending', 'done', 'absent', 'postponed')),
  checked_at  timestamptz,
  check_lat   double precision,
  check_lon   double precision,
  note        text not null default ''
);
create index if not exists tour_stops_tour on public.tour_stops (tour_id, position);

alter table public.tour_stops enable row level security;
drop policy if exists "stops: accès via tournée" on public.tour_stops;
create policy "stops: accès via tournée" on public.tour_stops for all to authenticated
  using (exists (select 1 from public.tours t where t.id = tour_id and (t.agent_id = auth.uid() or public.is_admin())))
  with check (exists (select 1 from public.tours t where t.id = tour_id and (t.agent_id = auth.uid() or public.is_admin())));

-- ---------- Vue de synthèse mensuelle (pratique pour un export SQL / tableur) ----------
create or replace view public.monthly_km with (security_invoker = on) as
select
  t.agent_id,
  p.full_name,
  date_trunc('month', t.tour_date)::date as month,
  count(*)                               as tours,
  sum(coalesce(t.validated_km, nullif(t.tracked_km, 0), t.planned_km, 0)) as km_retenus,
  count(*) filter (where t.validated_km is null) as non_validees
from public.tours t join public.profiles p on p.id = t.agent_id
where t.status = 'done'
group by 1, 2, 3;
