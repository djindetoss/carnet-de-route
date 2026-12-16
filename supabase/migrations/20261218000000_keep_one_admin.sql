-- L'étude doit toujours garder au moins un administrateur actif :
-- refuse de rétrograder ou de désactiver le dernier.
create or replace function public.keep_one_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.role = 'admin' and old.active and (new.role <> 'admin' or not new.active) then
    if not exists (select 1 from public.profiles where role = 'admin' and active and id <> old.id) then
      raise exception 'Il faut garder au moins un administrateur actif.';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.keep_one_admin() from public, anon, authenticated;

drop trigger if exists keep_one_admin on public.profiles;
create trigger keep_one_admin before update of role, active on public.profiles
  for each row execute function public.keep_one_admin();
