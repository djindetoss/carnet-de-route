-- Comptes supprimés : quand la personne a un historique (tournées, véhicule), on garde
-- seulement son nom pour les relevés d'indemnités déjà établis ; e-mail, domicile et accès sont effacés.
alter table public.profiles drop constraint if exists profiles_status_check;
alter table public.profiles add constraint profiles_status_check check (status in ('invited', 'active', 'deleted'));
