-- Les fonctions internes ne doivent pas être appelables via l'API (/rest/v1/rpc).
-- Les triggers s'exécutent quel que soit le droit EXECUTE (vérifié seulement à la création du trigger).
revoke execute on function public.handle_new_user()       from public, anon, authenticated;
revoke execute on function public.handle_user_confirmed() from public, anon, authenticated;
revoke execute on function public.guard_profile_update()  from public, anon, authenticated;
revoke execute on function public.guard_tour_update()     from public, anon, authenticated;
-- is_admin() est utilisée par les règles RLS : nécessaire aux utilisateurs connectés uniquement.
revoke execute on function public.is_admin() from public, anon;
grant  execute on function public.is_admin() to authenticated;
