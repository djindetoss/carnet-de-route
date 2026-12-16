import { CONFIG } from './config.js';
import { createBackend } from './data.js';
import * as geo from './geo.js';
import { DEFAULT_BAREME, monthAmount, rowFor } from './bareme.js';

// Lu AVANT que le client Supabase ne consomme le fragment d'URL.
const AUTH_INTENT = (location.hash.match(/type=(invite|recovery|signup|magiclink)/) || [])[1] || null;

// ---------------------------------------------------------------- utilitaires
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n, d = 1) => Number(n || 0).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtKm = (n) => (n == null || isNaN(n) ? '—' : `${num(n)} km`);
const fmtEur = (n) => Number(n || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const fmtDate = (d) => new Date(d + (d.length === 10 ? 'T12:00' : '')).toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtTime = (d) => (d ? new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '—');
const fmtMin = (m) => (m == null ? '—' : m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, '0')}`);
const todayISO = () => new Date().toLocaleDateString('sv-SE');
const monthISO = (d = new Date()) => d.toLocaleDateString('sv-SE').slice(0, 7);
const monthEnd = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).toLocaleDateString('sv-SE'); };
const monthLabel = (ym) => new Date(ym + '-15').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const kmRetained = (t) => (t.validated_km != null ? +t.validated_km : t.tracked_km > 0 ? +t.tracked_km : +(t.planned_km || 0));
const kmSource = (t) => (t.validated_km != null ? 'validé' : t.tracked_km > 0 ? 'GPS' : 'prévu');

function toast(msg, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.classList.add('out'), 3200);
  setTimeout(() => el.remove(), 3800);
}

async function guard(fn, btn) {
  if (btn) btn.disabled = true;
  try { return await fn(); }
  catch (e) { console.error(e); toast(e.message || String(e), 'error'); }
  finally { if (btn) btn.disabled = false; }
}

function modal(html) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><button class="modal-x" aria-label="Fermer">×</button>${html}</div>`;
  const close = () => { wrap.remove(); clearMaps(wrap); };
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.classList.contains('modal-x')) close(); });
  document.body.appendChild(wrap);
  wrap.close = close;
  return wrap;
}

// ---------------------------------------------------------------- cartes
const maps = new Map(); // élément -> carte Leaflet
function makeMap(el) {
  const m = L.map(el, { zoomControl: true });
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
  maps.set(el, m);
  return m;
}
function clearMaps(root = document) {
  for (const [el, m] of maps) if (!document.body.contains(el) || root.contains(el)) { m.remove(); maps.delete(el); }
}
const pin = (txt, cls = '') => L.divIcon({ className: '', html: `<div class="pin ${cls}">${esc(txt)}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] });
const officePin = () => L.divIcon({ className: '', html: '<div class="pin office">É</div>', iconSize: [30, 30], iconAnchor: [15, 15] });
const homePin = () => L.divIcon({ className: '', html: '<div class="pin home">⌂</div>', iconSize: [30, 30], iconAnchor: [15, 15] });
const PLACE = { office: { label: 'Étude', pin: '<span class="pin office">É</span>' }, home: { label: 'Domicile', pin: '<span class="pin home">⌂</span>' } };
const placePin = (p) => (PLACE[p?.kind] || PLACE.office).pin;
const placeName = (p) => (!p ? '' : PLACE[p.kind] ? PLACE[p.kind].label : 'Point fixe');
const STATUS = {
  pending: { label: 'À faire', cls: 'pending' },
  done: { label: 'Effectuée', cls: 'done' },
  absent: { label: 'Absent', cls: 'absent' },
  postponed: { label: 'Reportée', cls: 'postponed' },
};
const TOUR_STATUS = { planned: 'Planifiée', in_progress: 'En cours', done: 'Terminée' };

function drawTour(m, { start, end, stops, routeGeo, track }) {
  const bounds = [];
  if (routeGeo?.coordinates?.length) {
    const ll = routeGeo.coordinates.map(([lon, lat]) => [lat, lon]);
    L.polyline(ll, { color: '#8a2f50', weight: 4, opacity: 0.7, dashArray: '8 8' }).addTo(m);
    bounds.push(...ll);
  }
  if (track?.length) {
    const ll = track.map((p) => [p[0], p[1]]);
    L.polyline(ll, { color: '#4f1b2f', weight: 4 }).addTo(m);
    bounds.push(...ll);
  }
  for (const p of [start, end].filter(Boolean)) {
    L.marker([p.lat, p.lon], { icon: p.kind === 'home' ? homePin() : officePin() }).bindPopup(`<b>${placeName(p)}</b><br>${esc(p.label)}`).addTo(m);
    bounds.push([p.lat, p.lon]);
  }
  stops.forEach((s, i) => {
    L.marker([s.lat, s.lon], { icon: pin(i + 1, STATUS[s.status || 'pending']?.cls) })
      .bindPopup(`<b>${i + 1}.</b> ${esc(s.label)}${s.ref ? `<br><small>Réf. ${esc(s.ref)}</small>` : ''}`).addTo(m);
    bounds.push([s.lat, s.lon]);
  });
  if (bounds.length) m.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
  else m.setView([50.66, 3.09], 12);
}

// ---------------------------------------------------------------- état
let api;
const S = {
  me: null,
  settings: null,
  profiles: [],
  tab: 'tournee',
  planner: null,
  tracker: null,
  activeTour: null,
  flushTimer: null,
  liveTimer: null,
};
const brandName = () => S.settings?.office_name || CONFIG.APP_NAME;
const brandSub = () => S.settings?.office_title || CONFIG.APP_TITLE;
const brandInitials = () => {
  const words = (S.settings?.office_name || '').split(/[\s-]+/).filter((w) => /^[A-ZÀ-Ý]/.test(w) && !/^(Étude|Etude|Maître|Me|SCP|SELARL|SAS)$/i.test(w));
  return words.length ? words.slice(-2).map((w) => w[0]).join('').toUpperCase() : CONFIG.APP_INITIALS;
};
const sealHtml = (initials, cls = '') => `<div class="seal ${cls}"><span>${esc(initials)}</span><small>CDJ</small></div>`;
const office = () => (S.settings?.office_lat ? { label: S.settings.office_label, lat: +S.settings.office_lat, lon: +S.settings.office_lon, kind: 'office' } : null);
const bareme = () => S.settings?.bareme || DEFAULT_BAREME;
const profile = (id) => S.profiles.find((p) => p.id === id);
const nameOf = (id) => profile(id)?.full_name || '—';
const isAdmin = () => S.me?.role === 'admin';

// ---------- Véhicules et indemnités kilométriques ----------
// Les IK sont dues au propriétaire du véhicule utilisé (pas forcément au conducteur).
const ENERGY = { essence: 'Essence', diesel: 'Diesel', hybride: 'Hybride', electrique: 'Électrique' };
const vehicleById = (id) => (S.vehicles || []).find((v) => v.id === id) || (String(id).startsWith('p:') ? legacyVehicle(profile(String(id).slice(2))) : null);
// Repli pour les données antérieures au parc : le véhicule décrit dans le profil de l'agent.
const legacyVehicle = (p) => p && { id: 'p:' + p.id, label: p.vehicle || 'Véhicule personnel', plate: '', owner_id: p.id, fiscal_hp: p.fiscal_hp, electric: p.electric, energy: p.electric ? 'electrique' : 'essence', legacy: true };
const defaultVehicle = (p) => (p ? vehicleById(p.default_vehicle_id) || legacyVehicle(p) : null);
const vehicleOf = (t) => vehicleById(t.vehicle_id) || defaultVehicle(profile(t.agent_id));
const vehicleName = (v) => (v ? `${v.label}${v.plate ? ` (${v.plate})` : ''}` : '—');
const vehiclePower = (v) => (v ? `${v.fiscal_hp} CV${v.electric ? ' · électrique' : ''}` : '');
const crewNames = (t) => (t.crew || []).map(nameOf).join(', ');
const ikRules = () => ({ home_work: 'pro', cap_km: 40, ...(S.settings?.ik_rules || {}) });
const HOME_RULES = {
  pro: 'tous les kilomètres comptent',
  cap: 'trajets depuis/vers le domicile plafonnés',
  exclude: 'trajets depuis/vers le domicile exclus',
};
// Ajustement « domicile-travail » d'une tournée, selon la règle de l'étude (Paramètres).
function homeAdjust(t) {
  const rule = ikRules();
  const legs = t.options?.home_legs || [];
  if (rule.home_work === 'pro' || !legs.length) return 0;
  const adj = legs.reduce((sum, km) => sum + (rule.home_work === 'exclude' ? +km : Math.max(0, +km - (+rule.cap_km || 40))), 0);
  return Math.min(adj, kmRetained(t));
}
const kmIk = (t) => Math.max(0, kmRetained(t) - homeAdjust(t));
const ruleText = () => { const rule = ikRules(); return rule.home_work === 'cap' ? `trajets depuis/vers le domicile plafonnés à ${rule.cap_km} km` : HOME_RULES[rule.home_work]; };

function newPlanner() {
  return {
    date: todayISO(),
    agentId: S.me.id,
    vehicleId: defaultVehicle(S.me)?.id || null,
    crew: [],
    visits: [],
    // Départ : office | home | first | free — Arrivée : free | return | office | home | last
    startMode: localStorage.getItem('plan-start') || (office() ? 'office' : 'free'),
    endMode: localStorage.getItem('plan-end') || 'free',
    home: null,
    homeFor: null,
    result: null,
  };
}

// ---------------------------------------------------------------- démarrage
async function boot() {
  api = await createBackend(CONFIG);
  try { S.me = await api.currentProfile(); } catch (e) { console.error(e); S.me = null; }

  if (S.me && AUTH_INTENT && ['invite', 'recovery', 'magiclink'].includes(AUTH_INTENT) && !sessionStorage.getItem('pw-set')) return renderSetPassword();
  if (!S.me) return renderLogin();
  if (!S.me.active) {
    await api.signOut();
    return renderLogin('Votre compte est désactivé. Contactez l’étude.');
  }
  S.settings = await api.getSettings();
  S.profiles = await api.listProfiles();
  S.vehicles = await api.listVehicles().catch(() => []);
  S.planner = newPlanner();
  renderShell();
  // Reprise d'une tournée en cours (rechargement de page).
  const running = await api.listTours({ agentId: S.me.id, status: 'in_progress' });
  if (running.length) await resumeTracking(running[0].id);
  go(S.tab);
}

// ---------------------------------------------------------------- connexion
function renderLogin(message) {
  const demo = api.mode === 'demo';
  document.body.className = 'auth';
  $('#app').innerHTML = `
    <div class="auth-card">
      ${sealHtml(CONFIG.APP_INITIALS, 'big')}
      <h1>${esc(CONFIG.APP_NAME)}</h1>
      <p class="auth-title">${esc(CONFIG.APP_TITLE)}</p>
      <p class="muted">Gestion des tournées</p>
      ${message ? `<p class="alert">${esc(message)}</p>` : ''}
      ${demo ? `
        <p class="demo-note">Mode démonstration : les données restent dans ce navigateur. Choisissez un profil.</p>
        <div class="demo-users">
          ${api.demoUsers().map((u) => `<button class="demo-user" data-id="${u.id}"><b>${esc(u.full_name)}</b><span>${u.role === 'admin' ? 'Administratrice' : 'Agent'}</span></button>`).join('')}
        </div>
        <button class="btn link" id="demo-reset">Réinitialiser la démo</button>` : `
        <form id="login" class="stack">
          <label>E-mail<input type="email" name="email" autocomplete="username" required></label>
          <label>Mot de passe<input type="password" name="password" autocomplete="current-password" required></label>
          <button class="btn primary" type="submit">Se connecter</button>
          <button class="btn link" type="button" id="forgot">Mot de passe oublié ?</button>
        </form>
        <p class="muted small">L’accès se fait uniquement sur invitation de l’étude.</p>`}
    </div>`;
  if (demo) {
    $$('.demo-user').forEach((b) => b.addEventListener('click', async () => { await api.demoLogin(b.dataset.id); location.reload(); }));
    $('#demo-reset').addEventListener('click', () => { if (confirm('Effacer toutes les données de démonstration ?')) { api.demoReset(); localStorage.clear(); location.reload(); } });
    return;
  }
  $('#login').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    guard(async () => { await api.signIn(f.get('email'), f.get('password')); location.reload(); }, e.submitter);
  });
  $('#forgot').addEventListener('click', () => {
    const email = $('#login [name=email]').value;
    if (!email) return toast('Saisissez d’abord votre e-mail.', 'error');
    guard(async () => { await api.resetPassword(email); toast('Un lien de réinitialisation vous a été envoyé.', 'ok'); });
  });
}

function renderSetPassword() {
  document.body.className = 'auth';
  $('#app').innerHTML = `
    <div class="auth-card">
      ${sealHtml(CONFIG.APP_INITIALS, 'big')}
      <h1>Bienvenue ${esc(S.me.full_name || '')}</h1>
      <p class="muted">Choisissez votre mot de passe pour accéder à l’application des tournées.</p>
      <form id="pw" class="stack">
        <label>Nouveau mot de passe<input type="password" name="p1" minlength="10" autocomplete="new-password" required></label>
        <label>Confirmer<input type="password" name="p2" minlength="10" autocomplete="new-password" required></label>
        <button class="btn primary">Enregistrer</button>
      </form>
    </div>`;
  $('#pw').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (f.get('p1') !== f.get('p2')) return toast('Les mots de passe ne correspondent pas.', 'error');
    guard(async () => {
      await api.setPassword(f.get('p1'));
      sessionStorage.setItem('pw-set', '1');
      history.replaceState(null, '', location.pathname);
      location.reload();
    }, e.submitter);
  });
}

// ---------------------------------------------------------------- coquille
function renderShell() {
  document.body.className = '';
  document.title = `${brandName()} · Tournées`;
  const tabs = [
    ['tournee', 'Ma tournée', '<path d="M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>', 'Ma tournée', 'Tournée'],
    ['planifier', 'Planifier', '<path d="M4 6h16M4 12h10M4 18h7"/><circle cx="18" cy="16" r="3"/>'],
    ['historique', 'Historique', '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>', 'Historique', 'Histo.'],
    ['bilan', 'Tableau de bord', '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>', 'Bilan'],
    ...(isAdmin() ? [['admin', 'Administration', '<path d="M5 20V10M12 20V4M19 20v-7"/>', 'Admin']] : []),
  ];
  $('#app').innerHTML = `
    <header class="top">
      <div class="brand">
        ${sealHtml(brandInitials())}
        <div><div class="brand-name">${esc(brandName())}</div><div class="brand-sub">${esc(brandSub())}</div></div>
      </div>
      <div class="who">
        <span class="who-name">${esc(S.me.full_name)}<small>${isAdmin() ? 'Administratrice' : 'Agent'}</small></span>
        <button class="btn ghost sm" id="logout">${api.mode === 'demo' ? 'Changer de profil' : 'Déconnexion'}</button>
      </div>
    </header>
    ${api.mode === 'demo' ? '<div class="demo-banner">Mode démonstration — données locales à ce navigateur. Configurez Supabase pour la mise en production.</div>' : ''}
    <nav class="tabs">${tabs.map(([id, label, icon, short, tiny]) => `<button data-tab="${id}" title="${label}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icon}</svg><span class="t-long">${label}</span><span class="t-short">${short || label}</span><span class="t-tiny">${tiny || short || label}</span></button>`).join('')}</nav>
    <main id="view"></main>
    <footer>Adresses : Base Adresse Nationale (IGN) · Itinéraires : OSRM / © OpenStreetMap · Navigation : Google Maps, Waze, Plans</footer>`;
  $$('.tabs button').forEach((b) => b.addEventListener('click', () => go(b.dataset.tab)));
  $('#logout').addEventListener('click', async () => {
    if (S.tracker?.running && !confirm('Une tournée est en cours de suivi. Se déconnecter quand même ?')) return;
    S.tracker?.stop();
    await api.signOut();
    location.reload();
  });
}

function go(tab) {
  S.tab = tab;
  clearInterval(S.liveTimer);
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  const view = $('#view');
  clearMaps(view);
  view.innerHTML = '<div class="loading">Chargement…</div>';
  const fn = { tournee: viewTournee, planifier: viewPlanner, historique: viewHistory, bilan: viewDashboard, admin: viewAdmin }[tab];
  guard(() => fn(view));
}

// ================================================================ MA TOURNÉE
async function viewTournee(view) {
  if (S.activeTour) return viewActive(view);
  const tours = await api.listTours({ agentId: S.me.id, status: ['planned', 'in_progress'] });
  const today = todayISO();
  const list = tours.filter((t) => t.tour_date >= today || t.status === 'in_progress').reverse();
  const late = tours.filter((t) => t.tour_date < today && t.status === 'planned');
  view.innerHTML = `
    <section class="card">
      <h2>Bonjour ${esc(S.me.full_name.split(' ')[0])}</h2>
      <p class="muted">${new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
      ${list.length || late.length ? '' : `
        <div class="empty">Aucune tournée planifiée pour vous.<br><button class="btn primary" id="to-plan">Planifier une tournée</button></div>`}
      <div class="tour-list">${[...late, ...list].map((t) => tourRow(t, { start: true })).join('')}</div>
    </section>`;
  $('#to-plan')?.addEventListener('click', () => go('planifier'));
  bindTourRows(view);
}

function tourRow(t, { start = false, agent = false } = {}) {
  const canStart = start && t.status === 'planned' && t.agent_id === S.me.id;
  const late = t.status === 'planned' && t.tour_date < todayISO();
  return `
    <div class="tour-row" data-id="${t.id}">
      <div class="tour-main" data-open="${t.id}">
        <div class="tour-date">${fmtDate(t.tour_date)}${agent ? ` · <b>${esc(nameOf(t.agent_id))}</b>` : ''}</div>
        <div class="tour-meta">${t.stops_done ?? 0}/${t.stops_count ?? 0} adresses · prévu ${fmtKm(t.planned_km)}${t.status === 'done' ? ` · retenu <b>${fmtKm(kmRetained(t))}</b> <small>(${kmSource(t)})</small>` : ''}</div>
        <div class="tour-meta small muted">🚗 ${esc(vehicleName(vehicleOf(t)))}${t.crew?.length ? ` · avec ${esc(crewNames(t))}` : ''}</div>
      </div>
      <span class="badge ${t.status}${late ? ' late' : ''}">${late ? 'En retard' : TOUR_STATUS[t.status]}</span>
      ${canStart ? `<button class="btn primary sm" data-start="${t.id}">Démarrer</button>` : ''}
    </div>`;
}

function bindTourRows(root) {
  $$('[data-start]', root).forEach((b) => b.addEventListener('click', () => guard(() => startTour(b.dataset.start), b)));
  $$('[data-open]', root).forEach((b) => b.addEventListener('click', () => guard(() => openTourDetail(b.dataset.open))));
}

async function startTour(id) {
  if (S.activeTour) return toast('Une tournée est déjà en cours.', 'error');
  await api.updateTour(id, { status: 'in_progress', started_at: new Date().toISOString() });
  await resumeTracking(id);
  go('tournee');
}

async function resumeTracking(id) {
  const t = await api.getTour(id);
  S.activeTour = t;
  if (t.agent_id !== S.me.id) return;
  S.tracker?.stop();
  S.tracker = new geo.Tracker({ key: `track-${id}`, onUpdate: onTrackUpdate });
  S.tracker.seed(t.track, t.tracked_km);
  S.tracker.start();
  clearInterval(S.flushTimer);
  S.flushTimer = setInterval(() => flushTrack(), CONFIG.TRACK_FLUSH_MS);
}

async function flushTrack() {
  const t = S.activeTour, tr = S.tracker;
  if (!t || !tr) return;
  const lp = tr.points[tr.points.length - 1];
  try {
    await api.updateTour(t.id, {
      track: tr.points,
      tracked_km: +tr.km.toFixed(2),
      last_position: lp ? { lat: lp[0], lon: lp[1], at: new Date(lp[2] * 1000).toISOString() } : null,
    });
  } catch (e) { console.warn('Envoi de la trace différé', e); }
}

let live = null; // références de la vue active

// Application de guidage préférée (mémorisée sur l'appareil) et ouverture automatique.
const NAV_APPS = { waze: 'Waze', google: 'Google Maps', apple: 'Plans (Apple)' };
const navPref = () => ({
  app: NAV_APPS[localStorage.getItem('nav-app')] ? localStorage.getItem('nav-app') : 'waze',
  auto: localStorage.getItem('nav-auto') !== '0',
});
function navButtons(links) {
  const { app } = navPref();
  const order = [app, ...Object.keys(NAV_APPS).filter((k) => k !== app)];
  return `<div class="nav-links">${order.map((k, i) => `<a class="btn ${i === 0 ? 'primary' : ''}" href="${links[k]}" target="_blank" rel="noopener">${i === 0 ? '➤ ' : ''}${NAV_APPS[k].replace(' (Apple)', '')}</a>`).join('')}</div>`;
}
function openNav(p) {
  if (!p) return;
  const url = geo.navLinks(p)[navPref().app];
  window.open(url, '_blank', 'noopener');
}
function nextStop(t) { return t.stops.find((s) => s.status === 'pending'); }

function viewActive(view) {
  const t = S.activeTour;
  const opts = t.options || {};
  const done = t.stops.filter((s) => s.status !== 'pending').length;
  const nxt = nextStop(t);
  const nxtIdx = nxt ? t.stops.indexOf(nxt) : -1;
  const end = opts.end || (opts.roundtrip ? opts.start : null);
  const links = nxt ? geo.navLinks(nxt) : end ? geo.navLinks(end) : null;

  view.innerHTML = `
    <section class="card active-head">
      <div class="row between">
        <div><h2>Tournée en cours</h2><p class="muted">${fmtDate(t.tour_date)} · démarrée à ${fmtTime(t.started_at)}</p></div>
        <div class="kpis">
          <div><b>${done}/${t.stops.length}</b><span>adresses</span></div>
          <div><b id="live-km">${num(S.tracker?.km || 0)}</b><span>km parcourus</span></div>
        </div>
      </div>
      <div class="progress"><i style="width:${t.stops.length ? (done / t.stops.length) * 100 : 0}%"></i></div>
      <div class="gps" id="gps">GPS : en attente…</div>
    </section>

    <section class="card next ${nxt ? '' : 'finished'}" id="next-card">
      ${nxt ? `
        <div class="next-label">Adresse ${nxtIdx + 1} sur ${t.stops.length}</div>
        <h3>${esc(nxt.label)}</h3>
        ${nxt.ref ? `<div class="muted">Réf. dossier : ${esc(nxt.ref)}</div>` : ''}
        <div class="dist" id="dist"></div>
        ${navButtons(links)}
        <details class="nav-pref">
          <summary>Guidage : ${NAV_APPS[navPref().app]}${navPref().auto ? ' · ouverture automatique' : ''}</summary>
          <label>Application de guidage
            <select id="nav-app">${Object.entries(NAV_APPS).map(([k, v]) => `<option value="${k}" ${k === navPref().app ? 'selected' : ''}>${v}</option>`).join('')}</select>
          </label>
          <label class="check"><input type="checkbox" id="nav-auto" ${navPref().auto ? 'checked' : ''}> Lancer le guidage vers l’adresse suivante dès qu’une adresse est cochée</label>
        </details>
        <textarea id="stop-note" rows="2" placeholder="Note de passage (facultatif)">${esc(nxt.note || '')}</textarea>
        <div class="check-actions">
          <button class="btn ok big" data-check="done">✓ Visite effectuée</button>
          <button class="btn warn" data-check="absent">Absent</button>
          <button class="btn" data-check="postponed">Reporter</button>
        </div>` : `
        <h3>Toutes les adresses ont été traitées</h3>
        ${end ? `<p>Arrivée · ${placeName(end)} : ${esc(end.label)}</p>
        ${navButtons(links)}` : ''}
        <p class="muted">Terminez la tournée une fois arrivé pour enregistrer la distance parcourue.</p>`}
    </section>

    <section class="card"><div class="map" id="active-map"></div></section>

    <section class="card">
      <h3>Ordre de passage</h3>
      <ol class="stops">${t.stops.map((s, i) => `
        <li class="${s.status}${s === nxt ? ' current' : ''}">
          <span class="pin ${STATUS[s.status].cls}">${i + 1}</span>
          <div class="grow"><div>${esc(s.label)}</div><small class="muted">${s.ref ? `Réf. ${esc(s.ref)} · ` : ''}${s.status === 'pending' ? 'À faire' : `${STATUS[s.status].label} à ${fmtTime(s.checked_at)}`}${s.note ? ` · ${esc(s.note)}` : ''}</small></div>
          ${s.status !== 'pending' ? `<button class="btn link sm" data-undo="${s.id}">Annuler</button>` : s !== nxt ? `<button class="btn link sm" data-jump="${s.id}">Y aller</button>` : ''}
        </li>`).join('')}</ol>
      <div class="row gap wrap">
        <button class="btn ${nxt ? '' : 'primary'}" id="finish">Terminer la tournée</button>
        <button class="btn ghost" id="pause">${S.tracker?.paused ? 'Reprendre le suivi GPS' : 'Mettre le suivi GPS en pause'}</button>
        ${api.mode === 'demo' && t.route_geojson ? '<button class="btn ghost" id="simulate">Simuler le trajet (démo)</button>' : ''}
      </div>
      <p class="muted small">Gardez l’application ouverte pendant la tournée : sur iPhone, le suivi GPS s’interrompt lorsque l’écran est verrouillé ou l’application en arrière-plan. Les trous éventuels sont complétés par la distance routière en fin de tournée.</p>
    </section>`;

  const m = makeMap($('#active-map', view));
  drawTour(m, { start: opts.start, end: opts.end, stops: t.stops, routeGeo: t.route_geojson });
  live = {
    map: m,
    track: L.polyline((S.tracker?.points || []).map((p) => [p[0], p[1]]), { color: '#4f1b2f', weight: 4 }).addTo(m),
    me: null,
    nxt,
    arrivedNotified: false,
  };
  onTrackUpdate(S.tracker);

  $$('[data-check]', view).forEach((b) => b.addEventListener('click', () => guard(() => checkStop(nxt, b.dataset.check), b)));
  $('#nav-app', view)?.addEventListener('change', (e) => { localStorage.setItem('nav-app', e.target.value); go('tournee'); });
  $('#nav-auto', view)?.addEventListener('change', (e) => { localStorage.setItem('nav-auto', e.target.checked ? '1' : '0'); go('tournee'); });
  $$('[data-undo]', view).forEach((b) => b.addEventListener('click', () => guard(() => undoStop(b.dataset.undo), b)));
  $$('[data-jump]', view).forEach((b) => b.addEventListener('click', () => jumpTo(b.dataset.jump)));
  $('#finish').addEventListener('click', (e) => guard(() => finishTour(), e.target));
  $('#pause').addEventListener('click', () => { if (!S.tracker) return; S.tracker.paused = !S.tracker.paused; go('tournee'); });
  $('#simulate')?.addEventListener('click', (e) => { e.target.disabled = true; S.tracker.simulate(t.route_geojson.coordinates); });
}

function onTrackUpdate(tr) {
  if (!tr || !live || !document.body.contains(live.map.getContainer())) return;
  const kmEl = $('#live-km'); if (kmEl) kmEl.textContent = num(tr.km);
  const gps = $('#gps');
  if (gps) {
    gps.className = 'gps ' + (tr.error ? 'err' : tr.paused ? 'paused' : tr.last ? 'ok' : '');
    gps.textContent = tr.error ? `GPS : ${tr.error}` : tr.paused ? 'GPS : suivi en pause'
      : tr.last ? `GPS actif · précision ${Math.round(tr.last.acc)} m · ${tr.points.length} points` : 'GPS : en attente du signal…';
  }
  live.track.setLatLngs(tr.points.map((p) => [p[0], p[1]]));
  if (tr.last) {
    const ll = [tr.last.lat, tr.last.lon];
    if (!live.me) live.me = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1 }).addTo(live.map);
    else live.me.setLatLng(ll);
    if (live.nxt) {
      const d = geo.haversine(tr.last, live.nxt) * 1000;
      const dist = $('#dist');
      const arrived = d <= CONFIG.ARRIVAL_RADIUS_M;
      if (dist) dist.innerHTML = arrived ? '<span class="arrived">📍 Vous êtes arrivé à cette adresse</span>' : `À vol d’oiseau : ${d < 1000 ? Math.round(d) + ' m' : num(d / 1000) + ' km'}`;
      $('#next-card')?.classList.toggle('arrived', arrived);
      if (arrived && !live.arrivedNotified) { live.arrivedNotified = true; navigator.vibrate?.(200); }
    }
  }
}

async function checkStop(stop, status) {
  const pos = S.tracker?.last;
  const patch = {
    status,
    checked_at: new Date().toISOString(),
    check_lat: pos?.lat ?? null,
    check_lon: pos?.lon ?? null,
    note: $('#stop-note')?.value?.trim() || '',
  };
  // L'enregistrement part tout de suite ; le guidage s'ouvre pendant le même appui
  // (sinon le téléphone bloque l'ouverture d'une autre application).
  const saving = api.updateStop(stop.id, patch);
  const t = S.activeTour, o = t.options || {};
  const following = t.stops.find((x) => x.status === 'pending' && x !== stop) || o.end || (o.roundtrip ? o.start : null);
  if (navPref().auto && following) openNav(following);
  Object.assign(stop, await saving);
  await syncTourCounters();
  toast(status === 'done' ? 'Visite enregistrée' : `Adresse marquée « ${STATUS[status].label} »`, 'ok');
  go('tournee');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function undoStop(id) {
  const s = S.activeTour.stops.find((x) => x.id === id);
  Object.assign(s, await api.updateStop(id, { status: 'pending', checked_at: null, check_lat: null, check_lon: null }));
  await syncTourCounters();
  go('tournee');
}

function jumpTo(id) {
  // Passer une adresse en tête des adresses restantes.
  const t = S.activeTour;
  const s = t.stops.find((x) => x.id === id);
  const nxt = nextStop(t);
  const i = t.stops.indexOf(s), j = t.stops.indexOf(nxt);
  t.stops.splice(i, 1);
  t.stops.splice(j, 0, s);
  guard(async () => {
    await Promise.all(t.stops.map((x, k) => (x.position !== k ? api.updateStop(x.id, { position: k }).then(() => { x.position = k; }) : null)));
    go('tournee');
  });
}

async function syncTourCounters() {
  const t = S.activeTour;
  await api.updateTour(t.id, { stops_done: t.stops.filter((s) => s.status !== 'pending').length });
  await flushTrack();
}

async function finishTour() {
  const t = S.activeTour;
  const pending = t.stops.filter((s) => s.status === 'pending').length;
  if (pending && !confirm(`${pending} adresse(s) n’ont pas été traitées. Terminer quand même ?`)) return;
  if (!pending && !confirm('Terminer la tournée et enregistrer la distance parcourue ?')) return;
  const tr = S.tracker;
  tr?.stop();
  clearInterval(S.flushTimer);
  const points = tr?.points || t.track || [];
  const km = points.length > 1 ? await geo.gapFilledKm(points) : 0;
  await api.updateTour(t.id, {
    status: 'done',
    ended_at: new Date().toISOString(),
    track: points,
    tracked_km: +km.toFixed(2),
    stops_done: t.stops.length - pending,
  });
  tr?.clear();
  S.tracker = null;
  S.activeTour = null;
  live = null;
  toast(km > 0 ? `Tournée terminée : ${num(km)} km enregistrés` : 'Tournée terminée (pas de trace GPS : la distance prévue sera retenue)', 'ok');
  go('historique');
}

// ================================================================ PLANIFIER
async function viewPlanner(view) {
  const P = S.planner;
  const off = office();
  if (P.homeFor !== P.agentId) {
    P.home = await api.getHome(P.agentId).then((h) => (h ? { ...h, kind: 'home' } : null)).catch(() => null);
    P.homeFor = P.agentId;
  }
  if (!off && P.startMode === 'office') P.startMode = 'free';
  if (!off && P.endMode === 'office') P.endMode = 'free';
  const needsHome = P.startMode === 'home' || P.endMode === 'home';
  const startPt = P.startMode === 'office' ? off : P.startMode === 'home' ? P.home : null;
  const endPt = P.endMode === 'office' ? off : P.endMode === 'home' ? P.home : null;
  const agentFirst = (nameOf(P.agentId) || '').split(' ')[0];
  const sel = (v, cur) => (v === cur ? 'selected' : '');
  const agents = S.profiles.filter((p) => p.active);
  const canPickAgent = isAdmin();
  const vehChoices = (S.vehicles || []).filter((v) => v.active || v.id === P.vehicleId);
  const dv = defaultVehicle(profile(P.agentId));
  if (dv?.legacy && !vehChoices.some((v) => v.id === dv.id)) vehChoices.push(dv);
  if (!vehChoices.some((v) => v.id === P.vehicleId)) P.vehicleId = dv?.id || vehChoices[0]?.id || null;
  P.crew = [];
  const ownsVehicle = (S.vehicles || []).some((v) => v.owner_id === P.agentId && v.active);
  view.innerHTML = `
    <section class="card">
      <h2>Adresses à visiter</h2>
      <div class="grid2">
        <label>Date de la tournée<input type="date" id="p-date" value="${P.date}"></label>
        <label>Conducteur (tournée réalisée par)
          <select id="p-agent" ${canPickAgent ? '' : 'disabled'}>
            ${agents.map((a) => `<option value="${a.id}" ${a.id === P.agentId ? 'selected' : ''}>${esc(a.full_name)}</option>`).join('')}
          </select>
        </label>
        <label>Véhicule
          <select id="p-veh">
            ${vehChoices.map((v) => `<option value="${v.id}" ${v.id === P.vehicleId ? 'selected' : ''}>${esc(vehicleName(v))} · ${esc(nameOf(v.owner_id))}</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="vehicle muted small" id="p-vehicle"></div>
      <div class="row gap wrap veh-actions">
        <button type="button" class="btn sm" id="p-veh-edit" hidden>Modifier ce véhicule</button>
        <button type="button" class="btn sm" id="p-veh-add">${ownsVehicle ? '+ Ajouter un véhicule' : '+ Encoder mon véhicule'}</button>
      </div>

      <label class="mt">Ajouter une adresse</label>
      <div class="search">
        <input type="search" id="p-search" placeholder="Adresse, lieu, tribunal…" autocomplete="off">
        <ul class="suggest" id="p-suggest" hidden></ul>
      </div>
      <details class="bulk">
        <summary>Coller une liste d’adresses (une par ligne)</summary>
        <textarea id="p-bulk" rows="5" placeholder="12 rue Nationale 59000 Lille&#10;Réf. 2026-114 ; 3 place de la Gare 59100 Roubaix"></textarea>
        <p class="muted small">Optionnel : une référence de dossier avant « ; ».</p>
        <button class="btn" id="p-bulk-go">Ajouter ces adresses</button>
      </details>

      ${startPt ? `<div class="office-line">${placePin(startPt)}<span>Départ : <b>${placeName(startPt)}</b> · ${esc(startPt.label)}</span></div>` : ''}
      <ol class="stops editable" id="p-list">${P.visits.map((v, i) => `
        <li>
          <span class="pin">${i + 1}</span>
          <div class="grow"><div>${esc(v.label)}</div>
            ${v.typed ? `<div class="uncertain">⚠ Correspondance incertaine pour « ${esc(v.typed)} » : vérifiez ou ressaisissez l’adresse.</div>` : ''}
            <input class="ref" data-ref="${i}" value="${esc(v.ref || '')}" placeholder="Réf. dossier"></div>
          <div class="mini-actions">
            <button class="icon" data-up="${i}" title="Monter" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button class="icon" data-down="${i}" title="Descendre" ${i === P.visits.length - 1 ? 'disabled' : ''}>↓</button>
            <button class="icon danger" data-del="${i}" title="Retirer">×</button>
          </div>
        </li>`).join('')}</ol>
      ${P.visits.length ? '' : '<p class="muted empty-sm">Aucune adresse pour le moment.</p>'}
      ${endPt && P.endMode !== 'return' ? `<div class="office-line">${placePin(endPt)}<span>Arrivée : <b>${placeName(endPt)}</b> · ${esc(endPt.label)}</span></div>` : ''}

      <fieldset class="options">
        <legend>Options du trajet</legend>
        <div class="grid2">
          <label>Départ
            <select id="o-start">
              ${off ? `<option value="office" ${sel('office', P.startMode)}>L’étude</option>` : ''}
              <option value="home" ${sel('home', P.startMode)}>Domicile de ${esc(agentFirst || 'l’agent')}</option>
              <option value="first" ${sel('first', P.startMode)}>La 1re adresse de la liste</option>
              <option value="free" ${sel('free', P.startMode)}>Libre (choisi par l’optimisation)</option>
            </select>
          </label>
          <label>Arrivée
            <select id="o-end">
              <option value="free" ${sel('free', P.endMode)}>Libre (dernière visite)</option>
              <option value="return" ${sel('return', P.endMode)}>Retour au point de départ</option>
              ${off ? `<option value="office" ${sel('office', P.endMode)}>L’étude</option>` : ''}
              <option value="home" ${sel('home', P.endMode)}>Domicile de ${esc(agentFirst || 'l’agent')}</option>
              <option value="last" ${sel('last', P.endMode)}>La dernière adresse de la liste</option>
            </select>
          </label>
        </div>
        ${needsHome && !P.home ? `
          <div class="home-missing">
            <p><b>Domicile de ${esc(agentFirst || 'l’agent')} non renseigné.</b> ${P.agentId === S.me.id || isAdmin() ? 'Saisissez-le une fois, il sera mémorisé (visible uniquement par l’agent et l’administration).' : ''}</p>
            ${P.agentId === S.me.id || isAdmin() ? `<div class="search">
              <input type="search" id="h-search" placeholder="Adresse du domicile" autocomplete="off">
              <ul class="suggest" id="h-suggest" hidden></ul>
            </div>` : ''}
          </div>` : ''}
        ${needsHome && P.home ? `<p class="muted small">Domicile : ${esc(P.home.label)} · <button type="button" class="btn link sm" id="h-change">modifier</button></p>` : ''}
      </fieldset>

      <button class="btn primary block" id="p-calc">Calculer le meilleur itinéraire</button>
      <p class="muted small center" id="p-hint"></p>
    </section>
    <section class="card" id="p-result">${P.result ? '' : '<div class="placeholder">L’itinéraire optimisé apparaîtra ici : ordre de passage, carte, distances et durée.</div>'}</section>`;

  const total = P.visits.length + (startPt ? 1 : 0) + (endPt && P.endMode !== 'return' ? 1 : 0);
  const homeMissing = needsHome && !P.home;
  $('#p-calc').disabled = total < 2 || !P.visits.length || homeMissing;
  $('#p-hint').textContent = homeMissing ? 'Renseignez le domicile pour calculer l’itinéraire.'
    : total < 2 || !P.visits.length ? 'Ajoutez au moins une adresse à visiter.' : `${P.visits.length} adresse(s) à visiter.`;
  const showVehicle = () => {
    const v = vehicleById(P.vehicleId);
    $('#p-vehicle').textContent = v ? `${vehiclePower(v)} · indemnités kilométriques versées à ${nameOf(v.owner_id)}` : 'Aucun véhicule : encodez le vôtre ci-dessous.';
    $('#p-veh-edit').hidden = !(v && !v.legacy && canEditVehicle(v));
  };
  showVehicle();

  const invalidate = () => { P.result = null; };
  $('#p-date').addEventListener('change', (e) => { P.date = e.target.value; });
  $('#p-agent').addEventListener('change', (e) => { P.agentId = e.target.value; P.vehicleId = defaultVehicle(profile(P.agentId))?.id || null; invalidate(); go('planifier'); });
  $('#p-veh')?.addEventListener('change', (e) => { P.vehicleId = e.target.value; showVehicle(); });
  // Après ajout / modification : on garde ce véhicule pour la tournée en cours.
  const afterVehicle = (saved) => { P.vehicleId = saved.id; go('planifier'); };
  $('#p-veh-edit').addEventListener('click', () => vehicleForm(vehicleById(P.vehicleId), { onSaved: afterVehicle }));
  $('#p-veh-add').addEventListener('click', () => vehicleForm(null, { onSaved: afterVehicle, owner: P.agentId }));

  // Autocomplétion
  const input = $('#p-search'), sug = $('#p-suggest');
  let results = [];
  const search = debounce(async () => {
    try {
      results = await geo.searchAddress(input.value, off);
      sug.innerHTML = results.map((r, i) => `<li data-i="${i}">${esc(r.label)}</li>`).join('');
      sug.hidden = !results.length;
    } catch (e) { toast(e.message, 'error'); }
  }, 250);
  input.addEventListener('input', search);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && results[0]) { e.preventDefault(); add(results[0]); } });
  sug.addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) add(results[+li.dataset.i]); });
  const add = (r) => { P.visits.push({ label: r.label, lat: r.lat, lon: r.lon, ref: '' }); invalidate(); go('planifier'); setTimeout(() => $('#p-search')?.focus(), 50); };

  $('#p-bulk-go').addEventListener('click', (e) => guard(async () => {
    const lines = $('#p-bulk').value.split('\n').map((l) => l.trim()).filter(Boolean);
    const missed = [];
    for (const line of lines) {
      const [a, b] = line.includes(';') ? line.split(';').map((x) => x.trim()) : ['', line];
      const r = (await geo.searchAddress(b, off))[0];
      if (r && r.score > 0.45) P.visits.push({ label: r.label, lat: r.lat, lon: r.lon, ref: a, typed: r.score < 0.7 ? b : '' });
      else missed.push(line);
    }
    invalidate();
    go('planifier');
    const unsure = P.visits.filter((v) => v.typed).length;
    if (missed.length) toast(`Non trouvée(s) : ${missed.join(' | ')}`, 'error');
    else if (unsure) toast(`${unsure} adresse(s) à vérifier (correspondance incertaine)`, 'error');
    else toast(`${lines.length} adresse(s) ajoutée(s)`, 'ok');
  }, e.target));

  $$('[data-ref]', view).forEach((el) => el.addEventListener('input', () => { P.visits[+el.dataset.ref].ref = el.value; if (P.result) { const v = P.result.orderedVisits.find((x) => x === P.visits[+el.dataset.ref]); if (v) v.ref = el.value; } }));
  $$('[data-del]', view).forEach((b) => b.addEventListener('click', () => { P.visits.splice(+b.dataset.del, 1); invalidate(); go('planifier'); }));
  const move = (i, d) => { const [x] = P.visits.splice(i, 1); P.visits.splice(i + d, 0, x); invalidate(); go('planifier'); };
  $$('[data-up]', view).forEach((b) => b.addEventListener('click', () => move(+b.dataset.up, -1)));
  $$('[data-down]', view).forEach((b) => b.addEventListener('click', () => move(+b.dataset.down, 1)));
  $('#o-start').addEventListener('change', (e) => { P.startMode = e.target.value; localStorage.setItem('plan-start', P.startMode); invalidate(); go('planifier'); });
  $('#o-end').addEventListener('change', (e) => { P.endMode = e.target.value; localStorage.setItem('plan-end', P.endMode); invalidate(); go('planifier'); });
  $('#h-change')?.addEventListener('click', () => { P.home = null; go('planifier'); });
  const hIn = $('#h-search'), hSug = $('#h-suggest');
  if (hIn) {
    let hRes = [];
    hIn.addEventListener('input', debounce(async () => {
      hRes = await geo.searchAddress(hIn.value, off).catch(() => []);
      hSug.innerHTML = hRes.map((x, i) => `<li data-i="${i}">${esc(x.label)}</li>`).join('');
      hSug.hidden = !hRes.length;
    }, 250));
    hSug.addEventListener('click', (e) => {
      const li = e.target.closest('li'); if (!li) return;
      const h = hRes[+li.dataset.i];
      guard(async () => {
        await api.saveHome(P.agentId, { label: h.label, lat: h.lat, lon: h.lon });
        P.home = { label: h.label, lat: h.lat, lon: h.lon, kind: 'home' };
        invalidate(); toast('Domicile enregistré', 'ok'); go('planifier');
      });
    });
  }

  $('#p-calc').addEventListener('click', (e) => guard(async () => {
    e.target.textContent = 'Calcul en cours…';
    const same = startPt && endPt && startPt.kind === endPt.kind; // ex. étude → étude = retour au départ
    P.result = await geo.planTour(P.visits, {
      start: startPt,
      end: same ? null : endPt,
      roundtrip: P.endMode === 'return' || !!same,
      firstIsStart: P.startMode === 'first',
      lastIsEnd: P.endMode === 'last',
    });
    renderPlanResult();
    $('#p-result').scrollIntoView({ behavior: 'smooth' });
  }, e.target).finally(() => { e.target.textContent = 'Calculer le meilleur itinéraire'; }));

  if (P.result) renderPlanResult();
}

function renderPlanResult() {
  const P = S.planner, R = P.result;
  const el = $('#p-result');
  clearMaps(el);
  const me = P.agentId === S.me.id;
  const legs = R.legs || [];
  const offset = R.start ? 0 : -1; // index de jambe arrivant sur la visite i
  el.innerHTML = `
    <h2>Itinéraire optimisé</h2>
    <div class="kpis wide">
      <div><b>${R.orderedVisits.length}</b><span>adresses</span></div>
      <div><b>${num(R.km)}</b><span>km estimés</span></div>
      <div><b>${fmtMin(R.min)}</b><span>de conduite</span></div>
    </div>
    ${R.approximate ? '<p class="alert">Service d’itinéraire injoignable : distances estimées à vol d’oiseau (+30 %).</p>' : ''}
    <div class="map" id="plan-map"></div>
    <ol class="stops">
      ${R.start ? `<li>${placePin(R.start)}<div class="grow">Départ · ${placeName(R.start)} : ${esc(R.start.label)}</div></li>` : ''}
      ${R.orderedVisits.map((v, i) => { const leg = legs[i + offset]; return `
        <li><span class="pin">${i + 1}</span><div class="grow"><div>${esc(v.label)}</div>
        <small class="muted">${v.ref ? `Réf. ${esc(v.ref)} · ` : ''}${leg ? `${num(leg.km)} km · ${fmtMin(leg.min)}` : 'point de départ'}</small></div></li>`; }).join('')}
      ${R.roundtrip || R.end ? (() => { const p = R.end || R.start || R.ordered[0]; const leg = legs[legs.length - 1]; return `<li>${R.end || R.start ? placePin(p) : '<span class="pin">↩</span>'}<div class="grow">${R.end ? `Arrivée · ${placeName(p)}` : 'Retour'} : ${esc(p.label)}<small class="muted"> · ${leg ? `${num(leg.km)} km · ${fmtMin(leg.min)}` : ''}</small></div></li>`; })() : ''}
    </ol>
    <div class="row gap wrap">
      <button class="btn primary" id="p-save">Enregistrer la tournée${me ? '' : ` pour ${esc(nameOf(P.agentId))}`}</button>
      ${me && P.date === todayISO() ? '<button class="btn ok" id="p-save-start">Enregistrer et démarrer</button>' : ''}
      <a class="btn ghost" target="_blank" rel="noopener" href="${gmapsMulti(R)}">Ouvrir dans Google Maps</a>
    </div>`;
  const m = makeMap($('#plan-map', el));
  drawTour(m, { start: R.start, end: R.end, stops: R.orderedVisits, routeGeo: R.geojson });
  $('#p-save').addEventListener('click', (e) => guard(() => saveTour(false), e.target));
  $('#p-save-start')?.addEventListener('click', (e) => guard(() => saveTour(true), e.target));
}

function gmapsMulti(R) {
  // Google Maps accepte jusqu'à 9 étapes intermédiaires.
  const pts = [...(R.start ? [R.start] : []), ...R.orderedVisits, ...(R.end ? [R.end] : R.roundtrip ? [R.start || R.ordered[0]] : [])];
  const ll = (p) => `${p.lat},${p.lon}`;
  const origin = R.start ? ll(R.start) : '';
  const dest = ll(pts[pts.length - 1]);
  const wps = pts.slice(R.start ? 1 : 0, -1).slice(0, 9).map(ll).join('|');
  return `https://www.google.com/maps/dir/?api=1${origin ? `&origin=${origin}` : ''}&destination=${dest}&travelmode=driving${wps ? `&waypoints=${encodeURIComponent(wps)}` : ''}`;
}

async function saveTour(startNow) {
  const P = S.planner, R = P.result;
  if (S.activeTour && startNow) throw new Error('Une tournée est déjà en cours.');
  // Kilomètres des trajets depuis / vers le domicile (pour la règle domicile-travail des IK).
  const legs = R.legs || [];
  const homeLegs = [];
  if (R.start?.kind === 'home' && legs.length) homeLegs.push(+legs[0].km.toFixed(2));
  if ((R.end?.kind === 'home' || (R.roundtrip && R.start?.kind === 'home')) && legs.length > (R.start?.kind === 'home' ? 1 : 0)) homeLegs.push(+legs[legs.length - 1].km.toFixed(2));
  const veh = vehicleById(P.vehicleId);
  const t = await api.createTour({
    agent_id: P.agentId,
    created_by: S.me.id,
    vehicle_id: veh && !veh.legacy ? veh.id : null,
    crew: P.crew,
    tour_date: P.date,
    status: 'planned',
    options: { start: R.start, end: R.end, roundtrip: R.roundtrip, startMode: P.startMode, endMode: P.endMode, home_legs: homeLegs },
    planned_km: +R.km.toFixed(2),
    planned_min: Math.round(R.min),
    route_geojson: R.geojson,
    stops_count: R.orderedVisits.length,
    stops_done: 0,
  }, R.orderedVisits.map((v) => ({ label: v.label, lat: v.lat, lon: v.lon, ref: v.ref || '' })));
  toast('Tournée enregistrée', 'ok');
  S.planner = newPlanner();
  if (startNow) await startTour(t.id);
  else go(P.agentId === S.me.id ? 'tournee' : 'historique');
}

// ================================================================ HISTORIQUE
async function viewHistory(view) {
  const f = (S.histFilter ||= { month: monthISO(), agent: isAdmin() ? '' : S.me.id });
  const tours = await api.listTours({ agentId: f.agent || undefined, from: f.month + '-01', to: monthEnd(f.month) });
  const done = tours.filter((t) => t.status === 'done');
  const km = done.reduce((s, t) => s + kmRetained(t), 0);
  view.innerHTML = `
    <section class="card">
      <h2>Historique des tournées</h2>
      <div class="grid2">
        <label>Mois<input type="month" id="h-month" value="${f.month}"></label>
        ${isAdmin() ? `<label>Agent<select id="h-agent"><option value="">Tous</option>${S.profiles.map((p) => `<option value="${p.id}" ${p.id === f.agent ? 'selected' : ''}>${esc(p.full_name)}</option>`).join('')}</select></label>` : ''}
      </div>
      <div class="kpis wide">
        <div><b>${done.length}</b><span>tournées terminées</span></div>
        <div><b>${num(km)}</b><span>km retenus</span></div>
        <div><b>${done.reduce((s, t) => s + (t.stops_done || 0), 0)}</b><span>adresses traitées</span></div>
      </div>
      <div class="tour-list">${tours.map((t) => tourRow(t, { start: true, agent: isAdmin() })).join('') || '<p class="muted empty-sm">Aucune tournée ce mois-ci.</p>'}</div>
    </section>`;
  $('#h-month').addEventListener('change', (e) => { f.month = e.target.value || monthISO(); go('historique'); });
  $('#h-agent')?.addEventListener('change', (e) => { f.agent = e.target.value; go('historique'); });
  bindTourRows(view);
}

async function openTourDetail(id) {
  const t = await api.getTour(id);
  const opts = t.options || {};
  const own = t.agent_id === S.me.id;
  const md = modal(`
    <h2>Tournée du ${fmtDate(t.tour_date)}</h2>
    <p class="muted">${esc(nameOf(t.agent_id))}${t.crew?.length ? ` · avec ${esc(crewNames(t))}` : ''} · <span class="badge ${t.status}">${TOUR_STATUS[t.status]}</span>${t.started_at ? ` · ${fmtTime(t.started_at)} → ${fmtTime(t.ended_at)}` : ''}</p>
    <p class="muted small">🚗 ${esc(vehicleName(vehicleOf(t)))} · ${esc(vehiclePower(vehicleOf(t)))} · IK pour ${esc(nameOf(vehicleOf(t)?.owner_id))}${homeAdjust(t) > 0 ? ` · ajustement domicile-travail −${num(homeAdjust(t))} km` : ''}</p>
    <div class="kpis wide">
      <div><b>${fmtKm(t.planned_km)}</b><span>prévu</span></div>
      <div><b>${fmtKm(t.tracked_km)}</b><span>GPS</span></div>
      <div><b>${fmtKm(t.validated_km)}</b><span>validé</span></div>
    </div>
    ${t.validation_note ? `<p class="muted small">Note de validation : ${esc(t.validation_note)}</p>` : ''}
    ${(t.route_geojson || t.track?.length || t.stops.length) ? '<div class="map" id="detail-map"></div>' : ''}
    ${t.stops.length ? `<table class="table"><thead><tr><th>#</th><th>Adresse</th><th>Statut</th><th>Heure</th><th>Note</th></tr></thead><tbody>
      ${t.stops.map((s, i) => `<tr><td>${i + 1}</td><td>${esc(s.label)}${s.ref ? `<br><small class="muted">Réf. ${esc(s.ref)}</small>` : ''}</td><td><span class="badge s-${s.status}">${STATUS[s.status].label}</span></td><td>${fmtTime(s.checked_at)}</td><td>${esc(s.note || '')}</td></tr>`).join('')}
    </tbody></table>` : '<p class="muted">Détail des adresses non disponible (données de démonstration).</p>'}
    ${isAdmin() && t.status === 'done' ? `
      <form id="validate" class="validate">
        <h3>Validation pour le remboursement</h3>
        <div class="grid2">
          <label>Kilomètres validés<input type="number" step="0.1" min="0" name="km" value="${t.validated_km ?? (t.tracked_km > 0 ? (+t.tracked_km).toFixed(1) : (+t.planned_km || 0).toFixed(1))}" required></label>
          <label>Commentaire<input name="note" value="${esc(t.validation_note || '')}" placeholder="ex. trajet personnel déduit"></label>
        </div>
        <button class="btn primary">Valider</button>
      </form>` : ''}
    <div class="row gap wrap mt">
      ${t.status === 'planned' && own ? '<button class="btn primary" id="d-start">Démarrer</button>' : ''}
      ${t.status === 'in_progress' && own ? '<button class="btn primary" id="d-open">Ouvrir la tournée en cours</button>' : ''}
      ${(isAdmin() || (own && t.status === 'planned')) ? '<button class="btn danger ghost" id="d-del">Supprimer</button>' : ''}
    </div>`);
  const mEl = $('#detail-map', md);
  if (mEl) drawTour(makeMap(mEl), { start: opts.start, end: opts.end, stops: t.stops, routeGeo: t.route_geojson, track: t.track });
  $('#validate', md)?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    guard(async () => {
      await api.updateTour(t.id, { validated_km: +f.get('km'), validation_note: f.get('note') });
      toast('Kilométrage validé', 'ok'); md.close(); go(S.tab);
    }, e.submitter);
  });
  $('#d-start', md)?.addEventListener('click', (e) => guard(async () => { md.close(); await startTour(t.id); }, e.target));
  $('#d-open', md)?.addEventListener('click', () => { md.close(); go('tournee'); });
  $('#d-del', md)?.addEventListener('click', (e) => {
    if (!confirm('Supprimer définitivement cette tournée ?')) return;
    guard(async () => {
      if (S.activeTour?.id === t.id) { S.tracker?.stop(); S.tracker?.clear(); S.tracker = null; S.activeTour = null; }
      await api.deleteTour(t.id); md.close(); toast('Tournée supprimée', 'ok'); go(S.tab);
    }, e.target);
  });
}

// ================================================================ TABLEAU DE BORD
// Indemnités d'UN véhicule pour un mois : tournées terminées, cumul annuel du véhicule, montant (au propriétaire).
function ikMonth(tours, v, ym) {
  const done = tours.filter((t) => t.status === 'done' && t.tour_date.slice(0, 4) === ym.slice(0, 4) && vehicleOf(t)?.id === v.id);
  const inMonth = done.filter((t) => t.tour_date.startsWith(ym)).sort((a, b) => a.tour_date.localeCompare(b.tour_date));
  const before = done.filter((t) => t.tour_date < ym + '-01').reduce((sum, t) => sum + kmIk(t), 0);
  const km = inMonth.reduce((sum, t) => sum + kmIk(t), 0);
  return {
    inMonth, before, km,
    adjust: inMonth.reduce((sum, t) => sum + homeAdjust(t), 0),
    stops: inMonth.reduce((sum, t) => sum + (t.stops_done || 0), 0),
    drivers: [...new Set(inMonth.map((t) => nameOf(t.agent_id)))],
    unvalidated: inMonth.filter((t) => t.validated_km == null).length,
    amount: monthAmount(before, km, v.fiscal_hp, bareme(), v.electric),
  };
}
// Véhicules dont `ownerId` est propriétaire (parc + véhicules « profil » apparaissant dans les tournées).
function ownedVehicles(tours, ownerId) {
  const list = (S.vehicles || []).filter((v) => v.owner_id === ownerId);
  for (const t of tours) { const v = vehicleOf(t); if (v && v.owner_id === ownerId && !list.some((x) => x.id === v.id)) list.push(v); }
  return list;
}
// Véhicules utilisés sur une liste de tournées.
function usedVehicles(tours) {
  const map = new Map();
  for (const t of tours) { const v = vehicleOf(t); if (v) map.set(v.id, v); }
  return [...map.values()];
}

async function viewDashboard(view) {
  const f = (S.dashFilter ||= { agent: S.me.id, month: monthISO() });
  if (!isAdmin()) f.agent = S.me.id;
  const p = profile(f.agent) || S.me;
  const year = f.month.slice(0, 4);
  const all = await api.listTours({ from: `${year}-01-01`, to: `${year}-12-31` });
  const tours = all.filter((t) => t.agent_id === p.id);                 // tournées conduites
  const done = tours.filter((t) => t.status === 'done');
  const inMonth = done.filter((t) => t.tour_date.startsWith(f.month)).sort((a, b) => a.tour_date.localeCompare(b.tour_date));
  const kmMonth = inMonth.reduce((sum, t) => sum + kmRetained(t), 0);
  const crewMonth = all.filter((t) => t.status === 'done' && t.tour_date.startsWith(f.month) && (t.crew || []).includes(p.id)).length;
  // Indemnités : véhicules appartenant à la personne
  const owned = ownedVehicles(all, p.id).map((v) => ({ v, M: ikMonth(all, v, f.month) }));
  const ikTotal = owned.reduce((sum, o) => sum + o.M.amount, 0);
  const ikUnvalidated = owned.reduce((sum, o) => sum + o.M.unvalidated, 0);
  const kmYear = done.reduce((sum, t) => sum + kmRetained(t), 0);
  const months = Array.from({ length: 12 }, (_, i) => {
    const ym = `${year}-${String(i + 1).padStart(2, '0')}`;
    const ts = done.filter((t) => t.tour_date.startsWith(ym));
    return { ym, label: new Date(ym + '-15').toLocaleDateString('fr-FR', { month: view.clientWidth < 520 ? 'narrow' : 'short' }).replace('.', ''), km: ts.reduce((sum, t) => sum + kmRetained(t), 0), n: ts.length };
  });
  const upcoming = tours.filter((t) => t.status !== 'done' && t.tour_date >= todayISO()).sort((a, b) => a.tour_date.localeCompare(b.tour_date)).slice(0, 5);
  const late = tours.filter((t) => t.status === 'planned' && t.tour_date < todayISO()).length;
  const usedOthers = [...new Set(inMonth.map((t) => vehicleOf(t)).filter((v) => v && v.owner_id !== p.id).map((v) => `${vehicleName(v)} (${nameOf(v.owner_id)})`))];

  view.innerHTML = `
    <section class="card">
      <div class="row between">
        <div><h2>Tableau de bord</h2><p class="muted">${esc(p.full_name)} · véhicule habituel : ${esc(vehicleName(defaultVehicle(p)))}</p></div>
      </div>
      <div class="grid2">
        ${isAdmin() ? `<label>Personne<select id="d-agent">${S.profiles.filter((x) => x.active || x.id === p.id).map((x) => `<option value="${x.id}" ${x.id === p.id ? 'selected' : ''}>${esc(x.full_name)}</option>`).join('')}</select></label>` : ''}
        <label>Mois<input type="month" id="d-month" value="${f.month}" max="${monthISO()}"></label>
      </div>
      <h3 class="mt">${monthLabel(f.month)}</h3>
      <div class="tiles">
        <div class="tile"><span>Tournées conduites</span><b>${inMonth.length}</b>${crewMonth ? `<small class="muted">+ ${crewMonth} en accompagnant</small>` : ''}</div>
        <div class="tile"><span>Adresses traitées</span><b>${inMonth.reduce((sum, t) => sum + (t.stops_done || 0), 0)}</b></div>
        <div class="tile"><span>Kilomètres parcourus</span><b>${num(kmMonth)}</b></div>
        <div class="tile accent"><span>Indemnités ${ikUnvalidated ? 'estimées' : ''}</span><b>${owned.length ? fmtEur(ikTotal) : '—'}</b>${owned.length ? '' : '<small class="muted">aucun véhicule à son nom</small>'}</div>
      </div>
      ${usedOthers.length ? `<p class="note muted">Véhicule(s) d’un tiers utilisé(s) ce mois-ci : ${esc(usedOthers.join(', '))}. Les indemnités correspondantes sont versées à leur propriétaire.</p>` : ''}
      ${ikUnvalidated ? `<p class="note warn-txt">${ikUnvalidated} tournée(s) pas encore validée(s) par l’étude : le montant est provisoire.</p>` : ''}
      ${late ? `<p class="note warn-txt">${late} tournée(s) planifiée(s) dans le passé n’ont pas été réalisées.</p>` : ''}
    </section>

    ${owned.length ? `<section class="card">
      <h3>Indemnités kilométriques · ${monthLabel(f.month)}</h3>
      <div class="ik-list">${owned.map(({ v, M }) => `
        <article class="ik-card">
          <header><b>${esc(vehicleName(v))}</b><small class="muted">${esc(vehiclePower(v))}${M.drivers.length ? ` · conduit par ${esc(M.drivers.join(', '))}` : ''}</small></header>
          <dl class="ik-figs">
            <div><dt>Tournées</dt><dd>${M.inMonth.length}</dd></div>
            <div><dt>Km retenus</dt><dd>${num(M.km)}</dd></div>
            <div class="amount"><dt>Indemnité</dt><dd>${fmtEur(M.amount)}</dd></div>
          </dl>
          ${M.adjust ? `<p class="muted small">Dont −${num(M.adjust)} km au titre de la règle domicile-travail.</p>` : ''}
          <div class="ik-actions">
            <button class="btn primary" data-vpdf="${v.id}">PDF</button>
            <button class="btn" data-vxlsx="${v.id}">Excel</button>
            <button class="btn" data-vprint="${v.id}">Imprimer</button>
          </div>
        </article>`).join('')}
      </div>
    </section>` : ''}

    <section class="card">
      <div class="row between"><h3>Kilomètres parcourus par mois · ${year}</h3><span class="muted small">Cumul : <b>${num(kmYear)} km</b></span></div>
      ${barChart(months, f.month, Math.min(view.clientWidth, 1100) - 44)}
      <details class="chart-table"><summary>Voir les données</summary>
        <table class="table"><thead><tr><th>Mois</th><th class="r">Tournées</th><th class="r">Km</th></tr></thead>
        <tbody>${months.map((m) => `<tr><td>${monthLabel(m.ym)}</td><td class="r">${m.n}</td><td class="r">${num(m.km)}</td></tr>`).join('')}</tbody></table>
      </details>
    </section>

    <section class="card">
      <h3>Tournées du mois</h3>
      <div class="tour-list">${inMonth.map((t) => tourRow(t)).join('') || '<p class="muted empty-sm">Aucune tournée terminée ce mois-ci.</p>'}</div>
      ${upcoming.length ? `<h3 class="mt">À venir</h3><div class="tour-list">${upcoming.map((t) => tourRow(t, { start: true })).join('')}</div>` : ''}
    </section>`;
  $('#d-agent')?.addEventListener('change', (e) => { f.agent = e.target.value; go('bilan'); });
  $('#d-month').addEventListener('change', (e) => { f.month = e.target.value || monthISO(); go('bilan'); });
  $$('[data-vpdf]', view).forEach((b) => b.addEventListener('click', () => guard(() => pdfStatement(b.dataset.vpdf, f.month), b)));
  $$('[data-vprint]', view).forEach((b) => b.addEventListener('click', () => guard(() => printStatement(b.dataset.vprint, f.month), b)));
  $$('[data-vxlsx]', view).forEach((b) => b.addEventListener('click', () => guard(() => xlsxStatement(b.dataset.vxlsx, f.month), b)));
  bindTourRows(view);
  bindChart(view);
}

// Histogramme simple (une seule série) : barres fines, extrémité arrondie, info-bulle au survol.
function barChart(months, selected, width = 640) {
  const W = Math.max(300, Math.round(width)), H = 200, padL = 36, padB = 24, padT = 12;
  const max = Math.max(10, ...months.map((m) => m.km));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const y = (v) => padT + (H - padT - padB) * (1 - v / top);
  const bw = (W - padL) / months.length;
  const barW = Math.min(28, bw - 6);
  const ticks = []; for (let v = 0; v <= top; v += step) ticks.push(v);
  return `<div class="chart" role="img" aria-label="Kilomètres retenus par mois">
    <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
      ${ticks.map((v) => `<line x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${padL - 6}" y="${y(v) + 4}" class="tick" text-anchor="end">${v}</text>`).join('')}
      ${months.map((m, i) => {
        const x = padL + i * bw + (bw - barW) / 2;
        const h = Math.max(0, y(0) - y(m.km));
        const rr = Math.min(4, h / 2, barW / 2);
        const path = h > 0 ? `M${x},${y(0)} V${y(m.km) + rr} Q${x},${y(m.km)} ${x + rr},${y(m.km)} H${x + barW - rr} Q${x + barW},${y(m.km)} ${x + barW},${y(m.km) + rr} V${y(0)} Z` : '';
        return `<g class="bar ${m.ym === selected ? 'sel' : ''}" data-tip="${esc(monthLabel(m.ym))} : ${num(m.km)} km · ${m.n} tournée(s)">
          <rect x="${padL + i * bw}" y="${padT}" width="${bw}" height="${H - padT - padB}" class="hit"/>
          ${path ? `<path d="${path}"/>` : ''}
          <text x="${x + barW / 2}" y="${H - 6}" class="tick" text-anchor="middle">${esc(m.label)}</text>
        </g>`;
      }).join('')}
    </svg>
    <div class="chart-tip" hidden></div>
  </div>`;
}
function niceStep(max) { const raw = max / 4; const p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= raw); }
function bindChart(root) {
  $$('.chart', root).forEach((c) => {
    const tip = $('.chart-tip', c);
    const place = (e, g) => {
      tip.textContent = g.dataset.tip; tip.hidden = false;
      const b = c.getBoundingClientRect();
      const x = Math.max(0, Math.min(e.clientX - b.left - tip.offsetWidth / 2, b.width - tip.offsetWidth));
      tip.style.left = `${x}px`; tip.style.top = `${Math.max(-8, e.clientY - b.top - 44)}px`;
    };
    $$('.bar', c).forEach((g) => {
      g.addEventListener('mousemove', (e) => place(e, g));
      g.addEventListener('click', (e) => place(e, g));
      g.addEventListener('mouseleave', () => { tip.hidden = true; });
    });
  });
}

// Données du relevé mensuel d'UN véhicule (IK au propriétaire), mises en forme pour le PDF et l'impression.
async function statementData(vehId, ym) {
  const v = vehicleById(vehId);
  if (!v) throw new Error('Véhicule introuvable');
  const owner = profile(v.owner_id) || { full_name: '—', email: '' };
  const year = ym.slice(0, 4);
  const tours = await api.listTours({ from: `${year}-01-01`, to: monthEnd(ym), status: 'done' });
  const M = ikMonth(tours, v, ym);
  const B = bareme();
  const row = rowFor(v.fiscal_hp, B);
  const stops = M.inMonth.length ? await api.listStops(M.inMonth.map((t) => t.id)) : [];
  const STOP_NOTE = { absent: ' (absent)', postponed: ' (reportée)', pending: ' (non traitée)' };
  const addresses = (t) => stops.filter((x) => x.tour_id === t.id).sort((a, b) => a.position - b.position)
    .map((x, i) => `${i + 1}. ${x.label}${STOP_NOTE[x.status] || ''}`).join('\n') || '-';
  const trajet = (t) => `${placeName(t.options?.start) || 'Libre'}${t.options?.end ? ` > ${placeName(t.options.end)}` : t.options?.roundtrip ? ' > retour' : ''}`;
  const who = (t) => `${nameOf(t.agent_id)}${t.crew?.length ? `\n+ ${crewNames(t)}` : ''}\n${trajet(t)}`;
  const slug = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '');
  const detail = M.inMonth.map((t) => ({
    date: new Date(t.tour_date + 'T12:00'), driver: nameOf(t.agent_id), crew: crewNames(t), trajet: trajet(t),
    addresses: addresses(t).split('\n').join(' ; '), visits: `${t.stops_done ?? 0}/${t.stops_count ?? 0}`,
    planned: t.planned_km != null ? +(+t.planned_km).toFixed(1) : null, adjust: +homeAdjust(t).toFixed(1), km: +kmIk(t).toFixed(1),
  }));
  return {
    v, owner, M, year, row, detail,
    office: { initials: brandInitials(), name: brandName(), sub: brandSub(), address: office()?.label || '' },
    month: monthLabel(ym),
    agentLabel: 'Bénéficiaire', signLabel: 'Le bénéficiaire',
    agent: { name: owner.full_name, email: owner.email || '', vehicle: vehicleName(v), power: `${v.fiscal_hp} CV${v.electric ? ' - 100 % électrique' : ''}` },
    columns: ['Date', 'Conducteur · trajet', 'Adresses', 'Visites', 'Km prévus', 'Km retenus'],
    rows: M.inMonth.map((t) => [
      new Date(t.tour_date + 'T12:00').toLocaleDateString('fr-FR'), who(t), addresses(t), `${t.stops_done ?? 0}/${t.stops_count ?? 0}`,
      t.planned_km != null ? num(t.planned_km) : '-', num(kmIk(t)),
    ]),
    totalLabel: `Total du mois · ${M.inMonth.length} tournée(s)`, totalStops: String(M.stops), totalKm: `${num(M.km)} km`,
    calc: [
      [`Kilomètres cumulés en ${year} avec ce véhicule avant ce mois`, `${num(M.before)} km`],
      ['Kilomètres du mois', `${num(M.km)} km`],
      ...(M.adjust > 0 ? [[`Dont règle domicile-travail (${ruleText()})`, `-${num(M.adjust)} km déjà déduits`]] : []),
      [`Barème : ${B.label} ${B.year}, ${row.cv} CV${row.cv === 7 ? ' et +' : ''}${v.electric ? `, +${Math.round((B.electric_bonus || 0) * 100)} % électrique` : ''}`,
        `jusqu'à 5 000 km : d x ${row.a1} · 5 001 à 20 000 km : d x ${row.a2} + ${row.b2} · au-delà : d x ${row.a3}`],
    ],
    amountLabel: `Indemnité du mois${M.unvalidated ? ' (provisoire)' : ''}`, amount: fmtEur(M.amount),
    notes: [
      ...(M.unvalidated ? [`${M.unvalidated} tournée(s) en attente de validation par l'étude : montant provisoire.`] : []),
      'Indemnité du mois = barème(cumul annuel du véhicule en fin de mois) - barème(cumul annuel en début de mois). Indemnités dues au propriétaire du véhicule.',
    ],
    generated: `Document généré le ${new Date().toLocaleDateString('fr-FR')} à ${fmtTime(new Date())}.`,
    fileName: `Releve-IK-${slug(owner.full_name)}-${slug(v.label)}-${ym}.pdf`,
  };
}
async function pdfStatement(vehId, ym) {
  const d = await statementData(vehId, ym);
  const { statementsPdf } = await import('./pdf.js');
  deliverFile(await statementsPdf([d], d.fileName.replace(/\.pdf$/, '')), d.fileName, 'Relevé PDF');
}
async function pdfAllStatements(ym) {
  const tours = await api.listTours({ from: ym + '-01', to: monthEnd(ym), status: 'done' });
  const list = [];
  for (const v of usedVehicles(tours)) {
    const d = await statementData(v.id, ym);
    if (d.rows.length) list.push(d);
  }
  if (!list.length) return toast('Aucune tournée terminée ce mois-ci.', 'error');
  const { statementsPdf } = await import('./pdf.js');
  deliverFile(await statementsPdf(list, `Releves-IK-${ym}`), `Releves-IK-${ym}.pdf`, `${list.length} relevé(s) PDF`);
}

// Relevé d'un véhicule au format Excel (mêmes chiffres que le PDF, en nombres calculables).
async function xlsxStatement(vehId, ym) {
  const D = await statementData(vehId, ym);
  const rows = [
    [brandName()], [`${brandSub()}${office() ? ' · ' + office().label : ''}`], [],
    ['Relevé des indemnités kilométriques', D.month],
    ['Bénéficiaire', D.agent.name], ['Véhicule', D.agent.vehicle], ['Puissance fiscale', D.agent.power], [],
    ['Date', 'Conducteur', 'Accompagnant(s)', 'Trajet', 'Adresses', 'Visites', 'Km prévus', 'Km retenus'],
  ];
  const head = rows.length;
  D.detail.forEach((x) => rows.push([x.date, x.driver, x.crew, x.trajet, x.addresses, x.visits, x.planned, x.km]));
  rows.push(['Total', '', '', '', `${D.M.inMonth.length} tournée(s)`, D.M.stops, null, +D.M.km.toFixed(1)]);
  const calcStart = rows.length + 1;
  rows.push([], [`Km cumulés en ${D.year} avec ce véhicule avant ce mois`, +D.M.before.toFixed(1)], ['Km du mois', +D.M.km.toFixed(1)]);
  if (D.M.adjust > 0) rows.push([`Dont règle domicile-travail (${ruleText()}) : km déjà déduits`, +D.M.adjust.toFixed(1)]);
  D.calc.filter(([a]) => a.startsWith('Barème')).forEach(([a, b]) => rows.push([a, b]));
  rows.push([D.amountLabel, +D.M.amount.toFixed(2)]);
  const cellFormats = {};
  for (let r = calcStart; r < rows.length; r++) cellFormats[`B${r + 1}`] = r === rows.length - 1 ? 'eur' : 'km';
  const { buildXlsx } = await import('./xlsx-export.js');
  const blob = await buildXlsx([{ name: 'Relevé', rows, fromRow: head, formats: { 0: 'date', 6: 'km', 7: 'km' }, cellFormats, widths: [12, 18, 18, 18, 70, 8, 10, 11] }]);
  deliverFile(blob, D.fileName.replace(/\.pdf$/, '.xlsx'), 'Relevé Excel');
}

// Rapport du mois (administration) : synthèse par véhicule + détail des tournées.
async function xlsxReport(ym) {
  const rep = S.lastReport;
  const tours = (await api.listTours({ from: ym + '-01', to: monthEnd(ym), status: 'done' })).sort((a, b) => a.tour_date.localeCompare(b.tour_date));
  const stops = tours.length ? await api.listStops(tours.map((t) => t.id)) : [];
  const addr = (t) => stops.filter((x) => x.tour_id === t.id).sort((a, b) => a.position - b.position).map((x, i) => `${i + 1}. ${x.label}${x.status === 'done' ? '' : ` (${STATUS[x.status].label.toLowerCase()})`}`).join(' ; ');
  const trajet = (t) => `${placeName(t.options?.start) || 'Libre'}${t.options?.end ? ` > ${placeName(t.options.end)}` : t.options?.roundtrip ? ' > retour' : ''}`;
  const synth = [
    [`${brandName()} — Indemnités kilométriques — ${monthLabel(ym)}`], [],
    ['Bénéficiaire', 'Véhicule', 'CV', 'Électrique', 'Conducteur(s)', 'Tournées', 'Km du mois', 'Dont ajustement domicile', `Cumul ${ym.slice(0, 4)} avant`, 'Indemnité'],
    ...rep.rows.map((x) => [nameOf(x.v.owner_id), vehicleName(x.v), x.v.fiscal_hp, x.v.electric ? 'oui' : 'non', x.drivers.join(', '), x.inMonth.length, +x.km.toFixed(1), +x.adjust.toFixed(1), +x.before.toFixed(1), +x.amount.toFixed(2)]),
  ];
  synth.push(['Total', '', '', '', '', rep.rows.reduce((a, x) => a + x.inMonth.length, 0), +rep.rows.reduce((a, x) => a + x.km, 0).toFixed(1), null, null, +rep.rows.reduce((a, x) => a + x.amount, 0).toFixed(2)]);
  const detail = [
    ['Date', 'Conducteur', 'Accompagnant(s)', 'Véhicule', 'Bénéficiaire IK', 'Trajet', 'Adresses', 'Visites', 'Km prévus', 'Km retenus'],
    ...tours.map((t) => [new Date(t.tour_date + 'T12:00'), nameOf(t.agent_id), crewNames(t), vehicleName(vehicleOf(t)), nameOf(vehicleOf(t)?.owner_id), trajet(t), addr(t), `${t.stops_done ?? 0}/${t.stops_count ?? 0}`, t.planned_km != null ? +(+t.planned_km).toFixed(1) : null, +kmIk(t).toFixed(1)]),
  ];
  const { buildXlsx } = await import('./xlsx-export.js');
  const blob = await buildXlsx([
    { name: 'Synthèse', rows: synth, fromRow: 3, formats: { 6: 'km', 7: 'km', 8: 'km', 9: 'eur' }, widths: [22, 26, 5, 10, 28, 9, 11, 14, 14, 12] },
    { name: 'Tournées', rows: detail, fromRow: 1, formats: { 0: 'date', 8: 'km', 9: 'km' }, widths: [12, 18, 18, 22, 18, 18, 80, 8, 10, 11] },
  ]);
  deliverFile(blob, `Indemnites-km-${ym}.xlsx`, 'Rapport Excel');
}

// Fichier prêt : partage direct (WhatsApp, Mail… sur téléphone) ou téléchargement.
// Le partage passe par un 2e appui : les téléphones n'autorisent l'ouverture de la feuille de partage que sur un geste de l'utilisateur.
function deliverFile(blob, filename, what) {
  const file = new File([blob], filename, { type: blob.type });
  const canShare = !!navigator.canShare?.({ files: [file] });
  const url = URL.createObjectURL(blob);
  const md = modal(`
    <h2>${esc(what)} prêt</h2>
    <p class="muted">${esc(filename)} · ${Math.max(1, Math.round(blob.size / 1024))} Ko</p>
    <div class="row gap wrap mt">
      ${canShare ? '<button class="btn primary" id="f-share">Partager… (WhatsApp, Mail, Drive…)</button>' : ''}
      <a class="btn ${canShare ? '' : 'primary'}" id="f-dl" href="${url}" download="${esc(filename)}">Télécharger</a>
    </div>
    ${canShare ? '' : '<p class="muted small mt">Pour l’envoyer par e-mail ou WhatsApp : téléchargez-le, puis joignez-le à votre message. Sur téléphone, le bouton « Partager » est proposé directement.</p>'}
    <p class="muted small">Ce document contient des adresses de personnes visitées : ne l’envoyez qu’à des destinataires autorisés (étude, expert-comptable).</p>`);
  $('#f-share', md)?.addEventListener('click', () => {
    navigator.share({ files: [file], title: filename }).then(() => md.close()).catch((e) => { if (e.name !== 'AbortError') toast('Partage impossible : utilisez « Télécharger ».', 'error'); });
  });
  $('#f-dl', md).addEventListener('click', () => setTimeout(() => md.close(), 300));
}

// Relevé mensuel imprimable : mêmes données que le PDF.
async function printStatement(vehId, ym) {
  const D = await statementData(vehId, ym);
  const sheet = document.createElement('div');
  sheet.id = 'print-sheet';
  sheet.innerHTML = `
    <header class="ps-head">
      ${sealHtml(brandInitials())}
      <div><div class="ps-name">${esc(brandName())}</div><div class="ps-sub">${esc(brandSub())}</div>${office() ? `<div class="ps-sub">${esc(office().label)}</div>` : ''}</div>
    </header>
    <h1>Relevé des indemnités kilométriques</h1>
    <p class="ps-month">${D.month}</p>
    <table class="ps-info">
      <tr><th>${D.agentLabel}</th><td>${esc(D.agent.name)}</td><th>Véhicule</th><td>${esc(D.agent.vehicle)}</td></tr>
      <tr><th>E-mail</th><td>${esc(D.agent.email)}</td><th>Puissance fiscale</th><td>${esc(D.agent.power)}</td></tr>
    </table>
    <table class="ps-table">
      <thead><tr>${D.columns.map((c, i) => `<th${i >= 3 ? ' class="r"' : ''}>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${D.rows.map((r) => `<tr>
        <td>${esc(r[0])}</td><td>${r[1].split('\n').map(esc).join('<br>')}</td>
        <td class="ps-addr">${r[2].split('\n').map(esc).join('<br>')}</td>
        <td class="r">${esc(r[3])}</td><td class="r">${esc(r[4])}</td><td class="r"><b>${esc(r[5])}</b></td></tr>`).join('') || '<tr><td colspan="6" class="center">Aucune tournée terminée ce mois-ci.</td></tr>'}
      </tbody>
      <tfoot><tr><td colspan="3">${esc(D.totalLabel)}</td><td class="r">${esc(D.totalStops)}</td><td></td><td class="r"><b>${esc(D.totalKm)}</b></td></tr></tfoot>
    </table>
    <table class="ps-calc">
      ${D.calc.map(([a, b]) => `<tr><th>${esc(a)}</th><td class="r small">${esc(b)}</td></tr>`).join('')}
      <tr class="total"><th>${esc(D.amountLabel)}</th><td class="r">${esc(D.amount)}</td></tr>
    </table>
    ${D.notes.map((n) => `<p class="ps-note">${esc(n)}</p>`).join('')}
    <div class="ps-sign">
      <div><b>${esc(D.signLabel)}</b><span>Date et signature</span></div>
      <div><b>Pour l’étude</b><span>Date, signature et cachet</span></div>
    </div>
    <p class="ps-foot">${esc(D.generated)}</p>`;
  document.getElementById('print-sheet')?.remove();
  document.body.appendChild(sheet);
  document.body.classList.add('printing-sheet');
  const prevTitle = document.title;
  document.title = D.fileName.replace(/\.pdf$/, '');
  const cleanup = () => { document.body.classList.remove('printing-sheet'); sheet.remove(); document.title = prevTitle; window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  setTimeout(() => window.print(), 50);
}

// ================================================================ ADMINISTRATION
async function viewAdmin(view) {
  view.innerHTML = `
    <details class="card fold" open id="a-live"><summary><h2>Tournées en cours</h2></summary><div class="body"></div></details>
    <details class="card fold" open id="a-report"><summary><h2>Rapport mensuel des indemnités kilométriques</h2></summary><div class="body"></div></details>
    <details class="card fold" id="a-users"><summary><h2>Agents, administrateurs &amp; invitations</h2></summary><div class="body"></div></details>
    <details class="card fold" id="a-vehicles"><summary><h2>Véhicules</h2></summary><div class="body"></div></details>
    <details class="card fold" id="a-settings"><summary><h2>Paramètres de l’étude &amp; barème</h2></summary><div class="body"></div></details>`;
  await Promise.all([adminLive(), adminReport(), adminUsers(), adminVehicles(), adminSettings()]);
  S.liveTimer = setInterval(() => adminLive().catch(() => {}), 30000);
}

async function adminLive() {
  const el = $('#a-live .body');
  if (!el) return;
  const tours = await api.listTours({ status: 'in_progress' });
  clearMaps(el);
  el.innerHTML = tours.length ? `
    <div class="map short" id="live-map"></div>
    <div class="tour-list">${tours.map((t) => `
      <div class="tour-row" data-open="${t.id}"><div class="tour-main">
        <div class="tour-date"><b>${esc(nameOf(t.agent_id))}</b> · ${t.stops_done}/${t.stops_count} adresses</div>
        <div class="tour-meta">Démarrée à ${fmtTime(t.started_at)} · ${fmtKm(t.tracked_km)} · dernière position ${t.last_position ? fmtTime(t.last_position.at) : '—'}</div>
      </div><span class="badge in_progress">En cours</span></div>`).join('')}</div>`
    : '<p class="muted">Aucune tournée en cours actuellement.</p>';
  if (tours.length) {
    const m = makeMap($('#live-map', el));
    const pts = [];
    tours.forEach((t) => { if (t.last_position) { L.marker([t.last_position.lat, t.last_position.lon], { icon: pin(nameOf(t.agent_id).split(' ').map((w) => w[0]).join(''), 'agent') }).addTo(m); pts.push([t.last_position.lat, t.last_position.lon]); } });
    const off = office();
    if (off) { L.marker([off.lat, off.lon], { icon: officePin() }).addTo(m); pts.push([off.lat, off.lon]); }
    if (pts.length > 1) m.fitBounds(pts, { padding: [30, 30], maxZoom: 14 }); else m.setView(pts[0] || [50.66, 3.09], 13);
  }
  bindTourRows(el);
}

async function adminReport() {
  const el = $('#a-report .body');
  const ym = (S.reportMonth ||= monthISO());
  const year = ym.slice(0, 4);
  const tours = await api.listTours({ from: `${year}-01-01`, to: monthEnd(ym), status: 'done' });
  const B = bareme();
  const vehicles = usedVehicles(tours);
  for (const v of S.vehicles || []) if (v.active && !vehicles.some((x) => x.id === v.id)) vehicles.push(v);
  const rows = vehicles.map((v) => ({ v, owner: profile(v.owner_id), ...ikMonth(tours, v, ym) }))
    .filter((r) => r.inMonth.length || r.v.active)
    .sort((a, b) => nameOf(a.v.owner_id).localeCompare(nameOf(b.v.owner_id)) || a.v.label.localeCompare(b.v.label));
  const tot = rows.reduce((a, r) => ({ km: a.km + r.km, amount: a.amount + r.amount, n: a.n + r.inMonth.length }), { km: 0, amount: 0, n: 0 });
  S.lastReport = { ym, rows };

  el.innerHTML = `
    <div class="row gap wrap end">
      <label>Mois<input type="month" id="r-month" value="${ym}"></label>
      <button class="btn" id="r-xlsx">Excel du mois</button>
      <button class="btn" id="r-pdf-all">Relevés PDF (tous les véhicules)</button>
      <button class="btn" id="r-print">Imprimer le rapport</button>
    </div>
    <div class="print-area" id="r-print-area">
      <h3 class="print-only">${esc(brandName())} — Indemnités kilométriques — ${monthLabel(ym)}</h3>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Bénéficiaire</th><th>Véhicule</th><th>Conducteur(s)</th><th class="r">Tournées</th><th class="r">Km du mois</th><th class="r">Cumul ${year} avant</th><th class="r">Indemnité</th></tr></thead>
        <tbody>${rows.map((r) => `
          <tr><td>${esc(nameOf(r.v.owner_id))}${r.unvalidated ? `<br><small class="warn-txt">${r.unvalidated} tournée(s) non validée(s)</small>` : ''}</td>
          <td>${esc(vehicleName(r.v))}<br><small class="muted">${r.v.fiscal_hp} CV${r.v.electric ? ' · élec. +' + Math.round((B.electric_bonus || 0) * 100) + ' %' : ''}</small></td>
          <td>${esc(r.drivers.join(', ') || '—')}</td>
          <td class="r">${r.inMonth.length}</td><td class="r">${num(r.km)}${r.adjust ? `<br><small class="muted">−${num(r.adjust)} domicile</small>` : ''}</td><td class="r">${num(r.before, 0)}</td><td class="r"><b>${fmtEur(r.amount)}</b><br><span class="no-print"><button class="btn link sm" data-pdf="${r.v.id}">PDF</button> · <button class="btn link sm" data-xlsx="${r.v.id}">Excel</button> · <button class="btn link sm" data-statement="${r.v.id}">Imprimer</button></span></td></tr>`).join('')}
        </tbody>
        <tfoot><tr><td colspan="3">Total</td><td class="r">${tot.n}</td><td class="r">${num(tot.km)}</td><td></td><td class="r"><b>${fmtEur(tot.amount)}</b></td></tr></tfoot>
      </table></div>
      <p class="muted small">Indemnités dues au propriétaire du véhicule, calculées par véhicule sur son cumul annuel (${esc(B.label)} ${esc(B.year)} ; indemnité du mois = barème(cumul fin de mois) − barème(cumul début de mois)). Km retenus = km validés, à défaut km GPS, à défaut km prévus ; règle domicile-travail : ${esc(ruleText())}.</p>
    </div>`;
  $('#r-month').addEventListener('change', (e) => { S.reportMonth = e.target.value || monthISO(); guard(adminReport); });
  $$('[data-statement]', el).forEach((b) => b.addEventListener('click', () => guard(() => printStatement(b.dataset.statement, ym), b)));
  $$('[data-pdf]', el).forEach((b) => b.addEventListener('click', () => guard(() => pdfStatement(b.dataset.pdf, ym), b)));
  $('#r-pdf-all').addEventListener('click', (e) => guard(() => pdfAllStatements(ym), e.target));
  $$('[data-xlsx]', el).forEach((b) => b.addEventListener('click', () => guard(() => xlsxStatement(b.dataset.xlsx, ym), b)));
  $('#r-xlsx').addEventListener('click', (e) => guard(() => xlsxReport(ym), e.target));
  $('#r-print').addEventListener('click', () => { document.body.classList.add('printing-report'); window.print(); setTimeout(() => document.body.classList.remove('printing-report'), 500); });
}

const ADMIN_RIGHTS_TXT = 'Un administrateur voit les tournées et la position de tous les agents, valide les kilomètres, édite les relevés d’indemnités, invite ou désactive des comptes (y compris d’autres administrateurs) et modifie les paramètres de l’étude.';
const ADMIN_RIGHTS = `<b>Droits d’administrateur :</b> ${ADMIN_RIGHTS_TXT.replace('Un administrateur ', '')}`;

async function adminUsers() {
  const el = $('#a-users .body');
  S.profiles = await api.listProfiles();
  const admins = S.profiles.filter((p) => p.role === 'admin' && p.active);
  el.innerHTML = `
    <p class="small"><b>Administrateurs (${admins.length}) :</b> ${admins.map((a) => esc(a.full_name)).join(', ')}.
      <span class="muted">Pour en ajouter un : invitez la personne avec le rôle « Administrateur », ou ouvrez « Modifier » sur un agent existant.</span></p>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Nom</th><th>Rôle</th><th>Véhicule habituel</th><th>Statut</th><th></th></tr></thead>
      <tbody>${S.profiles.filter((p) => p.status !== 'deleted').map((p) => `
        <tr class="${p.active ? '' : 'inactive'}"><td>${esc(p.full_name)}<br><small class="muted">${esc(p.email)}</small></td>
        <td>${p.role === 'admin' ? '<span class="badge admin">Administrateur</span>' : 'Agent'}</td>
        <td>${esc(vehicleName(defaultVehicle(p)))}<br><small class="muted">${esc(vehiclePower(defaultVehicle(p)))}</small></td>
        <td>${!p.active ? 'Désactivé' : p.status === 'invited' ? 'Invité' : 'Actif'}</td>
        <td class="row gap wrap"><button class="btn sm" data-edit="${p.id}">Modifier</button>${p.status === 'invited' && p.active && api.mode !== 'demo' ? `<button class="btn sm ghost" data-resend="${esc(p.email)}" data-name="${esc(p.full_name)}">Renvoyer</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>
    ${S.profiles.some((p) => p.status === 'deleted') ? `<p class="muted small">${S.profiles.filter((p) => p.status === 'deleted').length} compte(s) supprimé(s) : leur nom reste uniquement sur l’historique des tournées et des relevés.</p>` : ''}

    <form id="invite" class="invite">
      <h3>Inviter une personne</h3>
      <p class="muted small">La personne reçoit un e-mail d’invitation, choisit son mot de passe et accède directement à ses tournées. Si l’e-mail ne peut pas partir, l’application vous donne le lien à lui transmettre.</p>
      <div class="grid2">
        <label>Nom complet<input name="full_name" required></label>
        <label>E-mail<input type="email" name="email" required></label>
        <label>Rôle<select name="role" id="inv-role"><option value="agent">Agent</option><option value="admin">Administrateur</option></select></label>
        <label>Véhicule habituel<select name="vehicle_id"><option value="">— à choisir plus tard —</option>${(S.vehicles || []).filter((v) => v.active).map((v) => `<option value="${v.id}">${esc(vehicleName(v))} · ${esc(nameOf(v.owner_id))}</option>`).join('')}</select></label>
      </div>
      <p class="note small" id="inv-admin-note" hidden>${ADMIN_RIGHTS}</p>
      <button class="btn primary">Envoyer l’invitation</button>
    </form>`;
  $('#inv-role').addEventListener('change', (e) => { $('#inv-admin-note').hidden = e.target.value !== 'admin'; });
  $$('[data-edit]', el).forEach((b) => b.addEventListener('click', () => editUser(b.dataset.edit)));
  $$('[data-resend]', el).forEach((b) => b.addEventListener('click', () => guard(async () => {
    const r = await api.invite({ email: b.dataset.resend, resend: true });
    if (r?.link) showInviteLink(b.dataset.resend, b.dataset.name, r.link);
    else toast(`Invitation renvoyée à ${b.dataset.resend}`, 'ok');
  }, b)));
  $('#invite').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (f.get('role') === 'admin' && !confirm(`Donner les droits d’administrateur à ${f.get('full_name').trim()} ?\n\n${ADMIN_RIGHTS_TXT}`)) return;
    guard(async () => {
      const r = await api.invite({ full_name: f.get('full_name').trim(), email: f.get('email').trim(), role: f.get('role') });
      if (r?.id && f.get('vehicle_id')) await api.updateProfile(r.id, { default_vehicle_id: f.get('vehicle_id') });
      if (r?.link) showInviteLink(f.get('email').trim(), f.get('full_name').trim(), r.link);
      else toast(r?.demo ? 'Agent ajouté (démo : pas d’e-mail envoyé)' : `Invitation envoyée à ${f.get('email')}`, 'ok');
      await adminUsers();
    }, e.submitter);
  });
}

// Lorsque l'e-mail n'a pas pu partir (quota atteint), l'admin transmet lui-même le lien.
function showInviteLink(email, name, link) {
  const first = (name || '').split(' ')[0];
  const msg = `Bonjour ${first},\n\nVoici votre lien d’accès à l’application des tournées de l’étude. Ouvrez-le sur votre téléphone pour choisir votre mot de passe :\n${link}\n\nCe lien est personnel et à usage unique.`;
  const md = modal(`
    <h2>Lien d’invitation</h2>
    <p>Le compte de <b>${esc(name || email)}</b> est créé, mais l’e-mail n’a pas pu être envoyé automatiquement (limite d’envoi atteinte).
    Transmettez-lui ce lien vous-même (SMS, WhatsApp ou e-mail) :</p>
    <textarea readonly rows="4" id="inv-link">${esc(link)}</textarea>
    <div class="row gap wrap mt">
      <button class="btn primary" id="inv-copy">Copier le lien</button>
      ${navigator.share ? '<button class="btn" id="inv-share">Partager…</button>' : ''}
      <a class="btn" href="mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent('Accès à l’application des tournées')}&body=${encodeURIComponent(msg)}">Envoyer depuis ma messagerie</a>
    </div>
    <p class="muted small">Lien personnel et à usage unique, valable 24 heures. S’il expire, utilisez « Renvoyer » dans la liste des agents.</p>`);
  $('#inv-copy', md).addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(link); } catch { $('#inv-link', md).select(); document.execCommand('copy'); }
    toast('Lien copié', 'ok');
  });
  $('#inv-share', md)?.addEventListener('click', () => navigator.share({ title: 'Accès aux tournées', text: msg }).catch(() => {}));
}

async function editUser(id) {
  const p = profile(id);
  const self = id === S.me.id;
  let home = await api.getHome(id).catch(() => null);
  const md = modal(`
    <h2>${esc(p.full_name)}</h2><p class="muted">${esc(p.email)}</p>
    <form id="edit-user" class="stack">
      <label>Nom complet<input name="full_name" value="${esc(p.full_name)}" required></label>
      <div class="grid2">
        <label>Véhicule habituel<select name="vehicle_id"><option value="">—</option>${(S.vehicles || []).filter((v) => v.active || v.id === p.default_vehicle_id).map((v) => `<option value="${v.id}" ${v.id === p.default_vehicle_id ? 'selected' : ''}>${esc(vehicleName(v))} · ${esc(nameOf(v.owner_id))}</option>`).join('')}</select></label>
        <label>Rôle<select name="role" ${self ? 'disabled' : ''}><option value="agent" ${p.role === 'agent' ? 'selected' : ''}>Agent</option><option value="admin" ${p.role === 'admin' ? 'selected' : ''}>Administrateur</option></select></label>
      </div>
      <label>Domicile <small class="muted">(point de départ possible des tournées ; visible uniquement par l’agent et l’administration)</small>
        <div class="search">
          <input type="search" id="u-home" value="${esc(home?.label || '')}" placeholder="Adresse du domicile" autocomplete="off">
          <ul class="suggest" id="u-home-sug" hidden></ul>
        </div>
      </label>
      <label class="check"><input type="checkbox" name="active" ${p.active ? 'checked' : ''} ${self ? 'disabled' : ''}> Compte actif</label>
      ${self ? '<p class="muted small">Vous ne pouvez pas modifier votre propre rôle ni désactiver votre compte : demandez-le à un autre administrateur.</p>' : ''}
      <button class="btn primary">Enregistrer</button>
    </form>
    ${self ? '' : `<div class="danger-zone">
      <h3>Supprimer le compte</h3>
      <p class="muted small">Pour bloquer temporairement l’accès, décochez plutôt « Compte actif » : tout reste réversible.</p>
      <button class="btn danger" id="u-delete">Supprimer ${esc(p.full_name)}…</button>
    </div>`}`);
  $('#u-delete', md)?.addEventListener('click', () => { md.close(); confirmDeleteUser(p); });
  const hIn = $('#u-home', md), hSug = $('#u-home-sug', md);
  let hRes = [], homeChanged = false;
  hIn.addEventListener('input', debounce(async () => {
    homeChanged = true; home = null;
    hRes = await geo.searchAddress(hIn.value, office()).catch(() => []);
    hSug.innerHTML = hRes.map((x, i) => `<li data-i="${i}">${esc(x.label)}</li>`).join('');
    hSug.hidden = !hRes.length;
  }, 250));
  hSug.addEventListener('click', (e) => {
    const li = e.target.closest('li'); if (!li) return;
    const h = hRes[+li.dataset.i];
    home = { label: h.label, lat: h.lat, lon: h.lon }; homeChanged = true;
    hIn.value = h.label; hSug.hidden = true;
  });
  $('#edit-user', md).addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const patch = { full_name: f.get('full_name').trim(), default_vehicle_id: f.get('vehicle_id') || null };
    if (!self) { patch.role = f.get('role'); patch.active = !!f.get('active'); }
    if (!self && p.role !== 'admin' && patch.role === 'admin' && !confirm(`Donner les droits d’administrateur à ${p.full_name} ?\n\n${ADMIN_RIGHTS_TXT}`)) return;
    if (!self && p.role === 'admin' && patch.role !== 'admin' && !confirm(`Retirer les droits d’administrateur à ${p.full_name} ? La personne redevient agent.`)) return;
    if (homeChanged && hIn.value.trim() && !home) return toast('Choisissez le domicile dans la liste proposée.', 'error');
    guard(async () => {
      await api.updateProfile(id, patch);
      if (homeChanged) await api.saveHome(id, hIn.value.trim() ? home : null);
      if (S.planner.homeFor === id) S.planner.homeFor = null;
      if (self) Object.assign(S.me, patch);
      md.close(); toast('Profil mis à jour', 'ok'); await adminUsers(); await adminReport();
    }, e.submitter);
  });
}

// Suppression d'un compte : définitive. Avec un historique, seul le nom est conservé (relevés d'IK déjà établis).
async function confirmDeleteUser(p) {
  const tours = await api.listTours({});
  const used = tours.filter((t) => t.status !== 'planned' && (t.agent_id === p.id || (t.crew || []).includes(p.id) || t.created_by === p.id || t.validated_by === p.id));
  const planned = tours.filter((t) => t.status === 'planned' && t.agent_id === p.id);
  const owned = (S.vehicles || []).filter((v) => v.owner_id === p.id);
  const keep = used.length || owned.length;
  const md = modal(`
    <h2>Supprimer ${esc(p.full_name)} ?</h2>
    <p><b>Cette action est définitive.</b> La personne ne pourra plus se connecter et son adresse e-mail sera libérée.</p>
    <ul class="small">
      <li>Domicile enregistré : effacé.</li>
      ${planned.length ? `<li>${planned.length} tournée(s) planifiée(s) non commencée(s) : supprimée(s).</li>` : ''}
      ${keep ? `<li><b>Historique conservé</b> : ${used.length} tournée(s) réalisée(s)${owned.length ? ` et ${owned.length} véhicule(s) à son nom` : ''}. Seul son <b>nom</b> y reste visible, pour que les relevés d’indemnités déjà établis restent justifiables (pièces comptables).</li>`
        : '<li>Aucun historique : le compte est entièrement effacé.</li>'}
    </ul>
    ${owned.length ? '<p class="note small">Pensez à retirer ou réattribuer ses véhicules dans Administration → Véhicules s’ils ne servent plus.</p>' : ''}
    <label>Pour confirmer, tapez <b>SUPPRIMER</b><input id="del-confirm" autocomplete="off"></label>
    <div class="row gap mt">
      <button class="btn danger" id="del-go" disabled>Supprimer définitivement</button>
      <button class="btn" id="del-cancel">Annuler</button>
    </div>`);
  const input = $('#del-confirm', md), go = $('#del-go', md);
  input.addEventListener('input', () => { go.disabled = input.value.trim().toUpperCase() !== 'SUPPRIMER'; });
  $('#del-cancel', md).addEventListener('click', () => md.close());
  go.addEventListener('click', () => guard(async () => {
    const r = await api.deleteAgent(p.id);
    md.close();
    toast(r?.mode === 'archived' ? `${p.full_name} supprimé·e ; son nom reste sur l’historique.` : `${p.full_name} supprimé·e.`, 'ok');
    S.vehicles = await api.listVehicles();
    await adminUsers(); await adminReport(); await adminVehicles();
  }, go));
}

async function adminVehicles() {
  const el = $('#a-vehicles .body');
  S.vehicles = await api.listVehicles();
  el.innerHTML = `
    <p class="muted small">Les indemnités kilométriques sont calculées par véhicule et versées à son <b>propriétaire</b>, quel que soit le conducteur.</p>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Véhicule</th><th>Propriétaire (bénéficiaire IK)</th><th>Puissance</th><th>Énergie</th><th>Statut</th><th></th></tr></thead>
      <tbody>${S.vehicles.map((v) => `<tr class="${v.active ? '' : 'inactive'}">
        <td>${esc(v.label)}${v.plate ? `<br><small class="muted">${esc(v.plate)}</small>` : ''}</td>
        <td>${esc(nameOf(v.owner_id))}</td><td>${v.fiscal_hp} CV</td><td>${ENERGY[v.energy] || v.energy}</td>
        <td>${v.active ? 'Actif' : 'Retiré'}</td>
        <td><button class="btn sm" data-veh="${v.id}">Modifier</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Aucun véhicule.</td></tr>'}
      </tbody></table></div>
    <button class="btn primary mt" id="v-add">Ajouter un véhicule</button>`;
  $$('[data-veh]', el).forEach((b) => b.addEventListener('click', () => vehicleForm(S.vehicles.find((v) => v.id === b.dataset.veh))));
  $('#v-add').addEventListener('click', () => vehicleForm(null));
}

// Un agent peut encoder et modifier SES véhicules ; l'administration, tous.
const canEditVehicle = (v) => isAdmin() || v.owner_id === S.me.id;

function vehicleForm(v, { onSaved, owner } = {}) {
  const x = v || { label: '', plate: '', owner_id: isAdmin() ? owner || S.me.id : S.me.id, fiscal_hp: 5, energy: 'essence', active: true };
  const ownerP = profile(x.owner_id);
  const isDefault = ownerP?.default_vehicle_id === v?.id;
  const md = modal(`
    <h2>${v ? 'Modifier le véhicule' : 'Nouveau véhicule'}</h2>
    <form id="veh-form" class="stack">
      <div class="grid2">
        <label>Modèle<input name="label" value="${esc(x.label)}" placeholder="ex. Suzuki Swift" required></label>
        <label>Immatriculation<input name="plate" value="${esc(x.plate || '')}" placeholder="facultatif"></label>
        ${!isAdmin() ? `<label>Propriétaire (bénéficiaire des IK)<input value="${esc(nameOf(x.owner_id))}" disabled></label>` : `<label>Propriétaire (bénéficiaire des IK)<select name="owner_id">${S.profiles.filter((p) => p.status !== 'deleted' || p.id === x.owner_id).map((p) => `<option value="${p.id}" ${p.id === x.owner_id ? 'selected' : ''}>${esc(p.full_name)}</option>`).join('')}</select></label>`}
        <label>Puissance fiscale (CV) <small class="muted">(carte grise, case P.6)</small><input type="number" name="fiscal_hp" min="1" max="20" value="${x.fiscal_hp}" required></label>
        <label>Énergie<select name="energy">${Object.entries(ENERGY).map(([k, l]) => `<option value="${k}" ${k === x.energy ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      </div>
      <label class="check"><input type="checkbox" name="is_default" ${!v || isDefault ? 'checked' : ''}> Véhicule habituel de son propriétaire (proposé par défaut au planificateur)</label>
      <label class="check"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}> Véhicule en service</label>
      <p class="muted small">Un véhicule retiré n’est plus proposé dans le planificateur ; son historique et ses indemnités sont conservés.</p>
      <button class="btn primary">Enregistrer</button>
    </form>`);
  $('#veh-form', md).addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const row = { id: v?.id, label: f.get('label').trim(), plate: f.get('plate').trim(), owner_id: isAdmin() ? f.get('owner_id') : x.owner_id, fiscal_hp: +f.get('fiscal_hp'), energy: f.get('energy'), active: !!f.get('active') };
    guard(async () => {
      const saved = await api.saveVehicle(row);
      const ownerId = saved.owner_id;
      if (f.get('is_default') && profile(ownerId)?.default_vehicle_id !== saved.id) await api.updateProfile(ownerId, { default_vehicle_id: saved.id });
      S.vehicles = await api.listVehicles();
      S.profiles = await api.listProfiles();
      if (ownerId === S.me.id) S.me.default_vehicle_id = profile(ownerId)?.default_vehicle_id;
      md.close(); toast('Véhicule enregistré', 'ok');
      if (onSaved) onSaved(saved);
      else { await adminVehicles(); await adminUsers(); await adminReport(); }
    }, e.submitter);
  });
}

async function adminSettings() {
  const el = $('#a-settings .body');
  const B = structuredClone(bareme());
  const off = office();
  el.innerHTML = `
    <h3>Identité de l’étude</h3>
    <p class="muted small">Affichée uniquement aux utilisateurs connectés (le site public reste neutre).</p>
    <form id="s-identity" class="grid2">
      <label>Nom de l’étude<input name="office_name" value="${esc(S.settings?.office_name || '')}" placeholder="ex. Étude Maître X"></label>
      <label>Sous-titre<input name="office_title" value="${esc(S.settings?.office_title || '')}" placeholder="ex. Commissaire de justice"></label>
      <div><button class="btn primary">Enregistrer</button></div>
    </form>

    <h3 class="mt">Adresse de l’étude (point de départ des tournées)</h3>
    <div class="search">
      <input type="search" id="s-office" value="${esc(off?.label || '')}" placeholder="Adresse de l’étude" autocomplete="off">
      <ul class="suggest" id="s-suggest" hidden></ul>
    </div>
    <p class="muted small" id="s-office-ok">${off ? `Coordonnées : ${off.lat.toFixed(5)}, ${off.lon.toFixed(5)}` : 'Non renseignée'}</p>

    <h3 class="mt">Règle IK : trajets domicile-travail</h3>
    <form id="s-ik" class="stack">
      <p class="muted small">S’applique aux tournées qui partent du domicile du conducteur ou y reviennent (trajet domicile ↔ 1re / dernière adresse). À faire valider par l’expert-comptable de l’étude.</p>
      <label class="check"><input type="radio" name="home_work" value="pro" ${ikRules().home_work === 'pro' ? 'checked' : ''}> Compter tous les kilomètres de la tournée</label>
      <label class="check"><input type="radio" name="home_work" value="cap" ${ikRules().home_work === 'cap' ? 'checked' : ''}> Plafonner chaque trajet depuis / vers le domicile à
        <input type="number" name="cap_km" min="0" step="1" value="${ikRules().cap_km}" class="inline-num"> km</label>
      <label class="check"><input type="radio" name="home_work" value="exclude" ${ikRules().home_work === 'exclude' ? 'checked' : ''}> Exclure les trajets depuis / vers le domicile</label>
      <div><button class="btn primary">Enregistrer la règle</button></div>
    </form>

    <h3 class="mt">Barème kilométrique</h3>
    <form id="bareme">
      <div class="grid2">
        <label>Libellé<input name="label" value="${esc(B.label)}"></label>
        <label>Année<input type="number" name="year" value="${B.year}"></label>
        <label>Majoration électrique (%)<input type="number" step="1" name="bonus" value="${Math.round((B.electric_bonus || 0) * 100)}"></label>
      </div>
      <div class="table-wrap"><table class="table bareme">
        <thead><tr><th>CV</th><th>d ≤ 5 000 km</th><th>5 001 à 20 000 km</th><th>d &gt; 20 000 km</th></tr></thead>
        <tbody>${B.rows.map((r, i) => `<tr>
          <td>${r.cv}${i === B.rows.length - 1 ? ' et +' : ''}</td>
          <td>d × <input data-r="${i}" data-k="a1" value="${r.a1}" inputmode="decimal"></td>
          <td>(d × <input data-r="${i}" data-k="a2" value="${r.a2}" inputmode="decimal">) + <input data-r="${i}" data-k="b2" value="${r.b2}" inputmode="decimal"></td>
          <td>d × <input data-r="${i}" data-k="a3" value="${r.a3}" inputmode="decimal"></td></tr>`).join('')}
        </tbody></table></div>
      <p class="muted small">Vérifiez chaque année le barème publié par l’administration fiscale (BOFiP) et mettez-le à jour ici.</p>
      <div class="row gap"><button class="btn primary">Enregistrer le barème</button><button type="button" class="btn ghost" id="b-reset">Rétablir le barème par défaut</button></div>
    </form>`;

  $('#s-ik').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    guard(async () => {
      S.settings = await api.saveSettings({ ik_rules: { home_work: f.get('home_work'), cap_km: Math.max(0, +f.get('cap_km') || 40) } });
      toast('Règle enregistrée', 'ok'); await adminReport();
    }, e.submitter);
  });

  $('#s-identity').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    guard(async () => {
      S.settings = await api.saveSettings({ office_name: f.get('office_name').trim(), office_title: f.get('office_title').trim() });
      toast('Identité enregistrée', 'ok');
      renderShell(); go('admin');
    }, e.submitter);
  });

  const input = $('#s-office'), sug = $('#s-suggest');
  let results = [];
  input.addEventListener('input', debounce(async () => {
    results = await geo.searchAddress(input.value).catch(() => []);
    sug.innerHTML = results.map((r, i) => `<li data-i="${i}">${esc(r.label)}</li>`).join('');
    sug.hidden = !results.length;
  }, 250));
  sug.addEventListener('click', (e) => {
    const li = e.target.closest('li'); if (!li) return;
    const r = results[+li.dataset.i];
    guard(async () => {
      S.settings = await api.saveSettings({ office_label: r.label, office_lat: r.lat, office_lon: r.lon });
      if (S.planner.startMode === 'free') S.planner.startMode = 'office';
      toast('Adresse de l’étude enregistrée', 'ok'); await adminSettings();
    });
  });
  $('#bareme').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    $$('[data-r]', e.target).forEach((inp) => { B.rows[+inp.dataset.r][inp.dataset.k] = parseFloat(String(inp.value).replace(',', '.')); });
    if (B.rows.some((r) => ['a1', 'a2', 'b2', 'a3'].some((k) => !isFinite(r[k])))) return toast('Valeur de barème invalide', 'error');
    B.label = f.get('label'); B.year = +f.get('year'); B.electric_bonus = (+f.get('bonus') || 0) / 100;
    guard(async () => { S.settings = await api.saveSettings({ bareme: B }); toast('Barème enregistré', 'ok'); await adminReport(); }, e.submitter);
  });
  $('#b-reset').addEventListener('click', () => guard(async () => { S.settings = await api.saveSettings({ bareme: DEFAULT_BAREME }); await adminSettings(); await adminReport(); }));
}

// ---------------------------------------------------------------- lancement
window.addEventListener('beforeunload', () => { if (S.tracker?.running) flushTrack(); });
// Mise à jour automatique : dès qu'une nouvelle version est publiée, l'app se recharge
// (sauf pendant une tournée en cours, pour ne pas interrompre le suivi GPS : elle s'appliquera ensuite).
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    if (S.tracker) { toast('Nouvelle version disponible : elle s’appliquera à la prochaine ouverture de l’application.', 'ok'); return; }
    reloading = true; location.reload();
  });
}
boot().catch((e) => { console.error(e); $('#app').innerHTML = `<div class="auth-card"><h1>Erreur</h1><p>${esc(e.message)}</p></div>`; });

export { rowFor }; // (utilisé pour les tests manuels dans la console)
