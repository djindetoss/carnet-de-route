-- Chaque agent peut encoder et modifier SES véhicules (propriétaire = lui-même) et choisir son véhicule habituel.
-- Il peut utiliser pour une tournée n'importe quel véhicule actif de l'étude (ex. la Suzuki), sans pouvoir le modifier.
drop policy if exists "vehicles: ajout par le propriétaire" on public.vehicles;
create policy "vehicles: ajout par le propriétaire" on public.vehicles for insert to authenticated
  with check (owner_id = auth.uid());
drop policy if exists "vehicles: modification par le propriétaire" on public.vehicles;
create policy "vehicles: modification par le propriétaire" on public.vehicles for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Le véhicule habituel n'est plus réservé à l'administration (rôle, statut, e-mail restent protégés).
create or replace function public.guard_profile_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.role := old.role; new.active := old.active; new.fiscal_hp := old.fiscal_hp;
    new.electric := old.electric; new.vehicle := old.vehicle; new.email := old.email; new.status := old.status;
  end if;
  return new;
end $$;
revoke execute on function public.guard_profile_update() from public, anon, authenticated;
