-- Parc de véhicules, équipage des tournées et règles d'indemnités kilométriques.
-- Les IK sont dues au PROPRIÉTAIRE du véhicule utilisé (qui n'est pas forcément le conducteur).

-- ---------- Véhicules ----------
create table if not exists public.vehicles (
  id          uuid primary key default gen_random_uuid(),
  label       text not null,
  plate       text not null default '',
  owner_id    uuid not null references public.profiles(id),
  fiscal_hp   int  not null default 5 check (fiscal_hp between 1 and 20),
  energy      text not null default 'essence' check (energy in ('essence', 'diesel', 'hybride', 'electrique')),
  electric    boolean generated always as (energy = 'electrique') stored,
  consumption numeric(5,2),          -- L/100 km (ou kWh/100 km) : estimation du coût carburant
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

alter table public.vehicles enable row level security;
drop policy if exists "vehicles: lecture équipe" on public.vehicles;
create policy "vehicles: lecture équipe" on public.vehicles for select to authenticated using (true);
drop policy if exists "vehicles: admin" on public.vehicles;
create policy "vehicles: admin" on public.vehicles for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Véhicule habituel de chaque personne (proposé par défaut dans le planificateur).
alter table public.profiles add column if not exists default_vehicle_id uuid references public.vehicles(id) on delete set null;

create or replace function public.guard_profile_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.role := old.role; new.active := old.active; new.fiscal_hp := old.fiscal_hp;
    new.electric := old.electric; new.vehicle := old.vehicle; new.email := old.email; new.status := old.status;
    new.default_vehicle_id := old.default_vehicle_id;
  end if;
  return new;
end $$;
revoke execute on function public.guard_profile_update() from public, anon, authenticated;

-- ---------- Tournées : véhicule utilisé + équipage (accompagnants) ----------
alter table public.tours add column if not exists vehicle_id uuid references public.vehicles(id);
alter table public.tours add column if not exists crew uuid[] not null default '{}';
create index if not exists tours_vehicle_date on public.tours (vehicle_id, tour_date);

-- Lecture : le conducteur, les accompagnants, le propriétaire du véhicule et l'administration.
drop policy if exists "tours: lecture" on public.tours;
create policy "tours: lecture" on public.tours for select to authenticated
  using (
    agent_id = (select auth.uid())
    or (select auth.uid()) = any (crew)
    or public.is_admin()
    or exists (select 1 from public.vehicles v where v.id = vehicle_id and v.owner_id = (select auth.uid()))
  );

-- Adresses : lecture pour les mêmes personnes ; modification par le conducteur ou l'administration.
drop policy if exists "stops: accès via tournée" on public.tour_stops;
drop policy if exists "stops: lecture" on public.tour_stops;
create policy "stops: lecture" on public.tour_stops for select to authenticated
  using (exists (select 1 from public.tours t where t.id = tour_id));   -- RLS de tours appliquée
drop policy if exists "stops: écriture" on public.tour_stops;
create policy "stops: écriture" on public.tour_stops for all to authenticated
  using (exists (select 1 from public.tours t where t.id = tour_id and (t.agent_id = (select auth.uid()) or public.is_admin())))
  with check (exists (select 1 from public.tours t where t.id = tour_id and (t.agent_id = (select auth.uid()) or public.is_admin())));

-- ---------- Règles IK (trajet domicile-travail) ----------
-- home_work : 'pro' (tout compte) | 'cap' (chaque trajet depuis/vers le domicile plafonné à cap_km) | 'exclude'
alter table public.settings add column if not exists ik_rules jsonb not null default '{"home_work": "pro", "cap_km": 40}'::jsonb;

-- ---------- Reprise de l'existant : un véhicule par profil, rattaché aux tournées passées ----------
alter table public.tours disable trigger guard_tour;  -- reprise : les tournées terminées sont verrouillées
do $$
declare p record; vid uuid;
begin
  for p in select * from public.profiles where default_vehicle_id is null loop
    insert into public.vehicles (label, owner_id, fiscal_hp, energy)
    values (coalesce(nullif(p.vehicle, ''), 'Véhicule de ' || nullif(p.full_name, ''), 'Véhicule personnel'), p.id, p.fiscal_hp,
            case when p.electric then 'electrique' else 'essence' end)
    returning id into vid;
    update public.profiles set default_vehicle_id = vid where id = p.id;
    update public.tours set vehicle_id = vid where agent_id = p.id and vehicle_id is null;
  end loop;
end $$;
alter table public.tours enable trigger guard_tour;
