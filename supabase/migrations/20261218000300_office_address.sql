-- Adresse de l'étude par défaut : 8 Place Lisfranc, Croisé Laroche, 59700 Marcq-en-Barœul
-- (géocodée par la Base Adresse Nationale). Ne remplace que l'ancienne adresse provisoire.
update public.settings
set office_label = '8 Place Lisfranc, Croisé Laroche, 59700 Marcq-en-Barœul',
    office_lat = 50.665562, office_lon = 3.102755
where office_label = '867 Avenue de la République 59700 Marcq-en-Barœul';
