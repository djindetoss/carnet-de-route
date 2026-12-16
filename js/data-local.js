// Backend de démonstration : tout est stocké dans le localStorage du navigateur.
import { DEFAULT_BAREME } from './bareme.js';

const KEY = 'carnet-demo-v6';
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
const iso = (d) => d.toLocaleDateString('sv-SE');

function seed() {
  const admin = { id: uid(), email: 'r.adjagba@etude.demo', full_name: 'Rokia Adjagba', role: 'admin', vehicle: 'Peugeot 3008', fiscal_hp: 6, electric: false, active: true, status: 'active' };
  const a1 = { id: uid(), email: 'karim.agent@etude.demo', full_name: 'Karim Benali', role: 'agent', vehicle: 'Renault Clio', fiscal_hp: 4, electric: false, active: true, status: 'active' };
  const a2 = { id: uid(), email: 'julie.agent@etude.demo', full_name: 'Julie Lefebvre', role: 'agent', vehicle: 'Peugeot e-208', fiscal_hp: 3, electric: true, active: true, status: 'active' };

  // Parc : la Suzuki et la Mini appartiennent à Maître ADJAGBA (IK pour elle), la e-208 à Julie.
  const vSuzuki = { id: uid(), label: 'Suzuki Swift', plate: '', owner_id: admin.id, fiscal_hp: 4, energy: 'essence', electric: false, active: true };
  const vMini = { id: uid(), label: 'Mini Countryman (LOA)', plate: '', owner_id: admin.id, fiscal_hp: 6, energy: 'essence', electric: false, active: true };
  const vJulie = { id: uid(), label: 'Peugeot e-208', plate: '', owner_id: a2.id, fiscal_hp: 3, energy: 'electrique', electric: true, active: true };
  admin.default_vehicle_id = vMini.id; a1.default_vehicle_id = vSuzuki.id; a2.default_vehicle_id = vJulie.id;

  // Quelques tournées terminées sur les deux derniers mois, pour le rapport.
  const tours = [];
  const now = new Date();
  const cities = ['Roubaix', 'Tourcoing', 'Lille', 'Villeneuve-d\'Ascq', 'Wattrelos', 'Croix', 'Lambersart'];
  const cp = { Roubaix: '59100', Tourcoing: '59200', Lille: '59000', 'Villeneuve-d\'Ascq': '59650', Wattrelos: '59150', Croix: '59170', Lambersart: '59130' };
  const streets = ['rue Nationale', 'avenue Jean Jaurès', 'rue de la Gare', 'boulevard Gambetta', 'rue Pasteur', 'rue Victor Hugo', 'place de la République', 'rue du Général de Gaulle', 'rue Faidherbe', 'avenue de la Marne'];
  const stops = [];
  for (let back = 1; back <= 40; back++) {
    const d = new Date(now); d.setDate(now.getDate() - back);
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    for (const agent of [a1, a2]) {
      if ((back + (agent === a1 ? 0 : 1)) % 3 === 0) continue;
      const km = Math.round((35 + ((back * 17 + agent.fiscal_hp * 7) % 60)) * 10) / 10;
      const n = 5 + (back % 5);
      const tid = uid();
      for (let i = 0; i < n; i++) {
        const city = cities[(back + i) % cities.length];
        stops.push({
          id: uid(), tour_id: tid, position: i, ref: '',
          label: `${((back * 7 + i * 13) % 180) + 2} ${streets[(back + i * 3) % streets.length]} ${cp[city]} ${city}`,
          lat: 50.65, lon: 3.1, status: i < n - (back % 2) ? 'done' : 'absent', checked_at: null, check_lat: null, check_lon: null, note: '',
        });
      }
      tours.push({
        id: tid, agent_id: agent.id, vehicle_id: agent.default_vehicle_id,
        crew: agent === a1 && back % 4 === 0 ? [a2.id] : [], created_by: admin.id, tour_date: iso(d), status: 'done',
        options: { demo: true, cities: cities.slice(back % 4, back % 4 + 3) },
        planned_km: Math.round(km * 0.92 * 10) / 10, planned_min: Math.round(km * 2.1),
        tracked_km: km, validated_km: back > 12 ? km : null, validation_note: '',
        started_at: new Date(d.setHours(8, 30)).toISOString(), ended_at: new Date(d.setHours(16, 45)).toISOString(),
        last_position: null, stops_count: n, stops_done: n - (back % 2), created_at: d.toISOString(),
        route_geojson: null, track: [],
      });
    }
  }
  return {
    profiles: [admin, a1, a2],
    vehicles: [vSuzuki, vMini, vJulie],
    settings: {
      id: 1,
      office_name: 'Maître Rokia ADJAGBA',
      office_title: 'Commissaire de Justice',
      office_label: '8 Place Lisfranc, Croisé Laroche, 59700 Marcq-en-Barœul',
      office_lat: 50.665562, office_lon: 3.102755,
      bareme: DEFAULT_BAREME,
      ik_rules: { home_work: 'pro', cap_km: 40 },
    },
    tours,
    stops,
    currentUserId: null,
  };
}

export function createLocalBackend() {
  let db = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (!db) { db = seed(); localStorage.setItem(KEY, JSON.stringify(db)); }
  const save = () => localStorage.setItem(KEY, JSON.stringify(db));
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const strip = ({ route_geojson, track, ...rest }) => rest;
  const tick = () => new Promise((r) => setTimeout(r, 30));

  return {
    mode: 'demo',

    // ----- Démo -----
    demoUsers() { return clone(db.profiles.filter((p) => p.active)); },
    async demoLogin(id) { db.currentUserId = id; save(); },
    demoReset() { localStorage.removeItem(KEY); },

    // ----- Authentification -----
    async currentProfile() { await tick(); return clone(db.profiles.find((p) => p.id === db.currentUserId) || null); },
    async signIn() { throw new Error('En mode démo, choisissez un profil.'); },
    async signOut() { db.currentUserId = null; save(); },
    async resetPassword() {},
    async setPassword() {},

    // ----- Utilisateurs -----
    async deleteAgent(id) {
      if (id === db.currentUserId) throw new Error('Vous ne pouvez pas supprimer votre propre compte.');
      const p = db.profiles.find((x) => x.id === id);
      if (!p || p.status === 'deleted') throw new Error('Compte introuvable');
      if (p.role === 'admin' && p.active && !db.profiles.some((x) => x.id !== id && x.role === 'admin' && x.active)) throw new Error('Il faut garder au moins un administrateur actif.');
      db.tours = db.tours.filter((t) => !(t.agent_id === id && t.status === 'planned'));
      const used = db.tours.some((t) => [t.agent_id, t.created_by, t.validated_by].includes(id) || (t.crew || []).includes(id)) || db.vehicles.some((v) => v.owner_id === id);
      delete db.homes?.[id];
      if (used) Object.assign(p, { active: false, status: 'deleted', email: null, default_vehicle_id: null });
      else db.profiles = db.profiles.filter((x) => x.id !== id);
      save();
      return { ok: true, mode: used ? 'archived' : 'deleted' };
    },
    async listProfiles() { return clone(db.profiles).sort((a, b) => a.full_name.localeCompare(b.full_name)); },
    async updateProfile(id, patch) {
      const p = db.profiles.find((x) => x.id === id);
      const next = { ...p, ...patch };
      if (p.role === 'admin' && p.active && (next.role !== 'admin' || !next.active) && !db.profiles.some((x) => x.id !== id && x.role === 'admin' && x.active)) throw new Error('Il faut garder au moins un administrateur actif.');
      Object.assign(p, patch); save(); return clone(p);
    },
    async invite({ email, full_name, role, fiscal_hp, vehicle, electric }) {
      if (db.profiles.some((p) => p.email.toLowerCase() === email.toLowerCase())) throw new Error('Cette adresse e-mail est déjà enregistrée.');
      const p = { id: uid(), email, full_name, role: role === 'admin' ? 'admin' : 'agent', fiscal_hp: Number(fiscal_hp) || 5, vehicle: vehicle || '', electric: !!electric, active: true, status: 'invited' };
      db.profiles.push(p); save();
      return { ok: true, id: p.id, demo: true };
    },

    // ----- Véhicules -----
    async listVehicles() { return clone(db.vehicles ||= []).sort((a, b) => a.label.localeCompare(b.label)); },
    async saveVehicle(v) {
      db.vehicles ||= [];
      const row = { ...v, electric: v.energy === 'electrique', active: v.active !== false };
      if (v.id) Object.assign(db.vehicles.find((x) => x.id === v.id), row);
      else { row.id = uid(); db.vehicles.push(row); }
      save(); return clone(db.vehicles.find((x) => x.id === (v.id || row.id)));
    },

    // ----- Domicile -----
    async getHome(userId) { return clone((db.homes ||= {})[userId] || null); },
    async saveHome(userId, home) {
      db.homes ||= {};
      if (home) db.homes[userId] = { label: home.label, lat: home.lat, lon: home.lon }; else delete db.homes[userId];
      save(); return clone(home);
    },

    // ----- Paramètres -----
    async getSettings() { return clone(db.settings); },
    async saveSettings(patch) { Object.assign(db.settings, patch); save(); return clone(db.settings); },

    // ----- Tournées -----
    async listTours({ agentId, from, to, status } = {}) {
      await tick();
      const st = status ? (Array.isArray(status) ? status : [status]) : null;
      return clone(db.tours
        .filter((t) => (!agentId || t.agent_id === agentId) && (!from || t.tour_date >= from) && (!to || t.tour_date <= to) && (!st || st.includes(t.status)))
        .sort((a, b) => (b.tour_date + b.created_at).localeCompare(a.tour_date + a.created_at))
        .map(strip));
    },
    async listStops(tourIds) {
      const ids = new Set(tourIds);
      return clone(db.stops.filter((s) => ids.has(s.tour_id)).sort((a, b) => a.position - b.position));
    },
    async getTour(id) {
      const t = db.tours.find((x) => x.id === id);
      if (!t) throw new Error('Tournée introuvable');
      return clone({ ...t, stops: db.stops.filter((s) => s.tour_id === id).sort((a, b) => a.position - b.position) });
    },
    async createTour(tour, stops) {
      const t = { id: uid(), created_at: new Date().toISOString(), tracked_km: null, validated_km: null, validation_note: '', started_at: null, ended_at: null, last_position: null, track: [], ...tour };
      db.tours.push(t);
      stops.forEach((s, i) => db.stops.push({ id: uid(), status: 'pending', checked_at: null, check_lat: null, check_lon: null, note: '', ...s, tour_id: t.id, position: i }));
      save(); return clone(strip(t));
    },
    async updateTour(id, patch) {
      const t = db.tours.find((x) => x.id === id);
      Object.assign(t, patch); save(); return clone(strip(t));
    },
    async updateStop(id, patch) {
      const s = db.stops.find((x) => x.id === id);
      Object.assign(s, patch); save(); return clone(s);
    },
    async deleteTour(id) {
      db.tours = db.tours.filter((t) => t.id !== id);
      db.stops = db.stops.filter((s) => s.tour_id !== id);
      save();
    },
  };
}
