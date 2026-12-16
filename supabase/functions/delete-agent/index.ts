// Edge Function « delete-agent » : seul un administrateur actif peut supprimer un compte.
// - Sans historique : suppression complète (compte, profil, domicile).
// - Avec historique (tournées, véhicule) : accès supprimé, e-mail et domicile effacés ;
//   seul le nom reste sur l'historique, pour les relevés d'indemnités déjà établis.
// Déploiement : supabase functions deploy delete-agent
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Méthode non autorisée' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  const userClient = createClient(url, anon, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ error: 'Non authentifié' }, 401);

  const admin = createClient(url, service, { auth: { persistSession: false } });
  const { data: me } = await admin.from('profiles').select('role, active').eq('id', user.id).single();
  if (!me || me.role !== 'admin' || !me.active) return json({ error: 'Réservé aux administrateurs' }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'Requête invalide' }, 400); }
  const id = String(body.id ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Identifiant invalide' }, 400);
  if (id === user.id) return json({ error: 'Vous ne pouvez pas supprimer votre propre compte.' }, 400);

  const { data: target } = await admin.from('profiles').select('id, role, active, status').eq('id', id).maybeSingle();
  if (!target || target.status === 'deleted') return json({ error: 'Compte introuvable' }, 404);

  // Historique rattaché à la personne ?
  const count = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;
  const head = { count: 'exact' as const, head: true };
  const refs =
    await count(admin.from('tours').select('id', head).or(`agent_id.eq.${id},created_by.eq.${id},validated_by.eq.${id}`)) +
    await count(admin.from('tours').select('id', head).contains('crew', [id])) +
    await count(admin.from('vehicles').select('id', head).eq('owner_id', id));

  // D'abord le profil (le déclencheur refuse si c'est le dernier administrateur actif).
  const { error: upErr } = await admin.from('profiles')
    .update({ active: false, status: 'deleted', email: null, default_vehicle_id: null }).eq('id', id);
  if (upErr) return json({ error: upErr.message.includes('administrateur') ? upErr.message : `Suppression impossible : ${upErr.message}` }, 400);
  await admin.from('agent_homes').delete().eq('user_id', id);
  // Tournées encore à venir de la personne : supprimées (pas d'historique à conserver).
  await admin.from('tours').delete().eq('agent_id', id).eq('status', 'planned');

  const refsAfter = refs ? (
    await count(admin.from('tours').select('id', head).or(`agent_id.eq.${id},created_by.eq.${id},validated_by.eq.${id}`)) +
    await count(admin.from('tours').select('id', head).contains('crew', [id])) +
    await count(admin.from('vehicles').select('id', head).eq('owner_id', id))) : 0;

  if (!refsAfter) {
    // Aucun historique : suppression complète (le profil part avec le compte).
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) return json({ error: `Suppression du compte impossible : ${error.message}` }, 500);
    return json({ ok: true, mode: 'deleted' });
  }
  // Historique à conserver : compte de connexion supprimé (e-mail libéré), nom gardé sur les tournées.
  const { error } = await admin.auth.admin.deleteUser(id, true);
  if (error) return json({ error: `Suppression de l'accès impossible : ${error.message}` }, 500);
  return json({ ok: true, mode: 'archived' });
});
