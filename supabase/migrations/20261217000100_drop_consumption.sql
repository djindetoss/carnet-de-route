-- Décision de l'étude : remboursement aux kilomètres uniquement (barème IK) ; pas de suivi carburant.
alter table public.vehicles drop column if exists consumption;
