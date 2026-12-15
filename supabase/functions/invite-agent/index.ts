// Edge Function « invite-agent » : seul un administrateur actif peut inviter un agent.
// Déploiement : supabase functions deploy invite-agent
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

  // 1. Qui appelle ?
  const userClient = createClient(url, anon, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ error: 'Non authentifié' }, 401);

  const admin = createClient(url, service, { auth: { persistSession: false } });
  const { data: me } = await admin.from('profiles').select('role, active').eq('id', user.id).single();
  if (!me || me.role !== 'admin' || !me.active) return json({ error: 'Réservé aux administrateurs' }, 403);

  // 2. Données de l'invitation
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'Requête invalide' }, 400); }
  const email = String(body.email ?? '').trim().toLowerCase();
  const resend = body.resend === true; // renvoyer l'invitation d'un compte déjà créé
  const full_name = String(body.full_name ?? '').trim().slice(0, 120);
  const vehicle = String(body.vehicle ?? '').trim().slice(0, 120);
  const fiscal_hp = Math.min(20, Math.max(1, Number(body.fiscal_hp) || 5));
  const electric = Boolean(body.electric);
  const role = body.role === 'admin' ? 'admin' : 'agent';
  const redirectTo = typeof body.redirect_to === 'string' ? body.redirect_to : undefined;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Adresse e-mail invalide' }, 400);
  if (!resend && !full_name) return json({ error: 'Nom obligatoire' }, 400);

  if (resend) {
    const { data: prof } = await admin.from('profiles').select('id, status').eq('email', email).maybeSingle();
    if (!prof) return json({ error: 'Compte introuvable' }, 404);
    if (prof.status === 'active') return json({ error: 'Ce compte est déjà activé : utilisez « Mot de passe oublié ».' }, 400);
  }

  // 3. Invitation par e-mail ; si l'envoi est impossible (quota d'e-mails atteint, SMTP),
  //    on génère le lien d'invitation pour que l'administrateur le transmette lui-même.
  let userId: string | undefined;
  let link: string | undefined;
  let emailError: string | undefined;
  const sent = await admin.auth.admin.inviteUserByEmail(email, { data: { full_name }, redirectTo });
  if (!sent.error) {
    userId = sent.data.user.id;
  } else if (/already/i.test(sent.error.message) && !resend) {
    return json({ error: 'Cette adresse e-mail est déjà enregistrée.' }, 400);
  } else {
    emailError = sent.error.message;
    let gen = await admin.auth.admin.generateLink({ type: 'invite', email, options: { data: { full_name }, redirectTo } });
    // Compte déjà créé (renvoi) : lien de connexion à usage unique ; l'app demandera le mot de passe.
    if (gen.error && resend) gen = await admin.auth.admin.generateLink({ type: 'magiclink', email, options: { redirectTo } });
    if (gen.error) return json({ error: `Envoi impossible (${emailError}) et lien non généré : ${gen.error.message}` }, 400);
    userId = gen.data.user.id;
    link = gen.data.properties.action_link;
  }

  // 4. Profil complété avec la clé de service (rôle, véhicule, CV)
  if (!resend) {
    const { error: upErr } = await admin.from('profiles')
      .update({ full_name, vehicle, fiscal_hp, electric, role })
      .eq('id', userId);
    if (upErr) return json({ error: upErr.message }, 500);
  }

  return json({ ok: true, id: userId, emailed: !link, link, email_error: emailError });
});
