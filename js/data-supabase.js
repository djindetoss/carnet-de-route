import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const TOUR_LIST_COLS =
  'id,agent_id,created_by,vehicle_id,crew,tour_date,status,options,planned_km,planned_min,tracked_km,validated_km,validation_note,started_at,ended_at,last_position,stops_count,stops_done,created_at';

export function createSupabaseBackend(cfg) {
  const sb = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  const ok = ({ data, error }) => {
    if (error) throw new Error(error.message);
    return data;
  };
  const appUrl = () => location.origin + location.pathname;

  return {
    mode: 'supabase',

    // ----- Authentification -----
    async currentProfile() {
      const { data: { session } } = await sb.auth.getSession();
      if (!session) return null;
      return ok(await sb.from('profiles').select('*').eq('id', session.user.id).single());
    },
    async signIn(email, password) { ok(await sb.auth.signInWithPassword({ email, password })); },
    async signOut() { await sb.auth.signOut(); },
    async resetPassword(email) { ok(await sb.auth.resetPasswordForEmail(email, { redirectTo: appUrl() })); },
    async setPassword(password) { ok(await sb.auth.updateUser({ password })); },

    // ----- Utilisateurs -----
    async listProfiles() { return ok(await sb.from('profiles').select('*').order('full_name')); },
    async updateProfile(id, patch) { return ok(await sb.from('profiles').update(patch).eq('id', id).select().single()); },
    async deleteAgent(id) {
      const { data, error } = await sb.functions.invoke('delete-agent', { body: { id } });
      if (error) {
        let msg = error.message;
        try { msg = (await error.context.json()).error || msg; } catch {}
        throw new Error(msg);
      }
      return data;
    },
    async invite(payload) {
      const { data, error } = await sb.functions.invoke('invite-agent', { body: { ...payload, redirect_to: appUrl() } });
      if (error) {
        let msg = error.message;
        try { msg = (await error.context.json()).error || msg; } catch { /* ignoré */ }
        throw new Error(msg);
      }
      return data;
    },

    // ----- Véhicules -----
    async listVehicles() { return ok(await sb.from('vehicles').select('*').order('label')); },
    async saveVehicle(v) {
      const row = { label: v.label, plate: v.plate || '', owner_id: v.owner_id, fiscal_hp: v.fiscal_hp, energy: v.energy, active: v.active !== false };
      if (v.id) return ok(await sb.from('vehicles').update(row).eq('id', v.id).select().single());
      return ok(await sb.from('vehicles').insert(row).select().single());
    },

    // ----- Domicile (privé : l'agent et les admins) -----
    async getHome(userId) {
      return ok(await sb.from('agent_homes').select('label,lat,lon').eq('user_id', userId).maybeSingle());
    },
    async saveHome(userId, home) {
      if (!home) { ok(await sb.from('agent_homes').delete().eq('user_id', userId)); return null; }
      return ok(await sb.from('agent_homes').upsert({ user_id: userId, label: home.label, lat: home.lat, lon: home.lon, updated_at: new Date().toISOString() }).select('label,lat,lon').single());
    },

    // ----- Paramètres -----
    async getSettings() { return ok(await sb.from('settings').select('*').eq('id', 1).single()); },
    async saveSettings(patch) { return ok(await sb.from('settings').update(patch).eq('id', 1).select().single()); },

    // ----- Tournées -----
    async listTours({ agentId, from, to, status } = {}) {
      let q = sb.from('tours').select(TOUR_LIST_COLS)
        .order('tour_date', { ascending: false }).order('created_at', { ascending: false });
      if (agentId) q = q.eq('agent_id', agentId);
      if (from) q = q.gte('tour_date', from);
      if (to) q = q.lte('tour_date', to);
      if (status) q = Array.isArray(status) ? q.in('status', status) : q.eq('status', status);
      return ok(await q);
    },
    async listStops(tourIds) {
      const out = [];
      for (let i = 0; i < tourIds.length; i += 50) {
        out.push(...ok(await sb.from('tour_stops').select('tour_id,position,label,ref,status').in('tour_id', tourIds.slice(i, i + 50)).order('position')));
      }
      return out;
    },
    async getTour(id) {
      const t = ok(await sb.from('tours').select('*').eq('id', id).single());
      t.stops = ok(await sb.from('tour_stops').select('*').eq('tour_id', id).order('position'));
      return t;
    },
    async createTour(tour, stops) {
      const t = ok(await sb.from('tours').insert(tour).select().single());
      if (stops.length) {
        ok(await sb.from('tour_stops').insert(stops.map((s, i) => ({ ...s, tour_id: t.id, position: i }))));
      }
      return t;
    },
    async updateTour(id, patch) { return ok(await sb.from('tours').update(patch).eq('id', id).select(TOUR_LIST_COLS).single()); },
    async updateStop(id, patch) { return ok(await sb.from('tour_stops').update(patch).eq('id', id).select().single()); },
    async deleteTour(id) { ok(await sb.from('tours').delete().eq('id', id)); },
  };
}
