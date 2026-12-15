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
    L.polyline(ll, { color: '#1a2e4a', weight: 4, opacity: 0.55, dashArray: '8 8' }).addTo(m);
    bounds.push(...ll);
  }
  if (track?.length) {
    const ll = track.map((p) => [p[0], p[1]]);
    L.polyline(ll, { color: '#e05c3a', weight: 4 }).addTo(m);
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

function newPlanner() {
  return {
    date: todayISO(),
    agentId: S.me.id,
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
    ['tournee', 'Ma tournée', '<path d="M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>'],
    ['planifier', 'Planifier', '<path d="M4 6h16M4 12h10M4 18h7"/><circle cx="18" cy="16" r="3"/>'],
    ['historique', 'Historique', '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>'],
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
    <nav class="tabs">${tabs.map(([id, label, icon, short]) => `<button data-tab="${id}" title="${label}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icon}</svg><span class="t-long">${label}</span><span class="t-short">${short || label}</span></button>`).join('')}</nav>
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
    track: L.polyline((S.tracker?.points || []).map((p) => [p[0], p[1]]), { color: '#e05c3a', weight: 4 }).addTo(m),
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
  view.innerHTML = `
    <section class="card">
      <h2>Adresses à visiter</h2>
      <div class="grid2">
        <label>Date de la tournée<input type="date" id="p-date" value="${P.date}"></label>
        <label>Tournée réalisée par
          <select id="p-agent" ${canPickAgent ? '' : 'disabled'}>
            ${agents.map((a) => `<option value="${a.id}" ${a.id === P.agentId ? 'selected' : ''}>${esc(a.full_name)}</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="vehicle muted small" id="p-vehicle"></div>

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
    const a = profile(P.agentId);
    $('#p-vehicle').textContent = a ? `Véhicule : ${a.vehicle || 'à renseigner'} · ${a.fiscal_hp || '?'} CV${a.electric ? ' · électrique' : ''}` : '';
  };
  showVehicle();

  const invalidate = () => { P.result = null; };
  $('#p-date').addEventListener('change', (e) => { P.date = e.target.value; });
  $('#p-agent').addEventListener('change', (e) => { P.agentId = e.target.value; invalidate(); go('planifier'); });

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
  const t = await api.createTour({
    agent_id: P.agentId,
    created_by: S.me.id,
    tour_date: P.date,
    status: 'planned',
    options: { start: R.start, end: R.end, roundtrip: R.roundtrip, startMode: P.startMode, endMode: P.endMode },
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
    <p class="muted">${esc(nameOf(t.agent_id))} · <span class="badge ${t.status}">${TOUR_STATUS[t.status]}</span>${t.started_at ? ` · ${fmtTime(t.started_at)} → ${fmtTime(t.ended_at)}` : ''}</p>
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
// Calcule, pour un agent et un mois, les tournées terminées, le cumul annuel et l'indemnité.
function agentMonth(tours, p, ym) {
  const done = tours.filter((t) => t.status === 'done' && t.tour_date.slice(0, 4) === ym.slice(0, 4));
  const inMonth = done.filter((t) => t.tour_date.startsWith(ym)).sort((a, b) => a.tour_date.localeCompare(b.tour_date));
  const before = done.filter((t) => t.tour_date < ym + '-01').reduce((s, t) => s + kmRetained(t), 0);
  const km = inMonth.reduce((s, t) => s + kmRetained(t), 0);
  return {
    inMonth, before, km,
    stops: inMonth.reduce((s, t) => s + (t.stops_done || 0), 0),
    unvalidated: inMonth.filter((t) => t.validated_km == null).length,
    amount: monthAmount(before, km, p.fiscal_hp, bareme(), p.electric),
  };
}

async function viewDashboard(view) {
  const f = (S.dashFilter ||= { agent: S.me.id, month: monthISO() });
  if (!isAdmin()) f.agent = S.me.id;
  const p = profile(f.agent) || S.me;
  const year = f.month.slice(0, 4);
  const tours = await api.listTours({ agentId: p.id, from: `${year}-01-01`, to: `${year}-12-31` });
  const M = agentMonth(tours, p, f.month);
  const done = tours.filter((t) => t.status === 'done');
  const kmYear = done.reduce((s, t) => s + kmRetained(t), 0);
  const B = bareme();
  const amountYear = monthAmount(0, kmYear, p.fiscal_hp, B, p.electric);
  const months = Array.from({ length: 12 }, (_, i) => {
    const ym = `${year}-${String(i + 1).padStart(2, '0')}`;
    const ts = done.filter((t) => t.tour_date.startsWith(ym));
    return { ym, label: new Date(ym + '-15').toLocaleDateString('fr-FR', { month: view.clientWidth < 520 ? 'narrow' : 'short' }).replace('.', ''), km: ts.reduce((s, t) => s + kmRetained(t), 0), n: ts.length };
  });
  const upcoming = tours.filter((t) => t.status !== 'done' && t.tour_date >= todayISO()).sort((a, b) => a.tour_date.localeCompare(b.tour_date)).slice(0, 5);
  const late = tours.filter((t) => t.status === 'planned' && t.tour_date < todayISO()).length;

  view.innerHTML = `
    <section class="card">
      <div class="row between">
        <div><h2>Tableau de bord</h2><p class="muted">${esc(p.full_name)} · ${esc(p.vehicle || 'véhicule à renseigner')} · ${p.fiscal_hp} CV${p.electric ? ' · électrique' : ''}</p></div>
        <div class="row gap wrap"><button class="btn primary" id="d-pdf">Relevé PDF · ${monthLabel(f.month)}</button><button class="btn" id="d-print">Imprimer</button></div>
      </div>
      <div class="grid2">
        ${isAdmin() ? `<label>Agent<select id="d-agent">${S.profiles.filter((x) => x.active || x.id === p.id).map((x) => `<option value="${x.id}" ${x.id === p.id ? 'selected' : ''}>${esc(x.full_name)}</option>`).join('')}</select></label>` : ''}
        <label>Mois<input type="month" id="d-month" value="${f.month}" max="${monthISO()}"></label>
      </div>
      <h3 class="mt">${monthLabel(f.month)}</h3>
      <div class="tiles">
        <div class="tile"><span>Tournées terminées</span><b>${M.inMonth.length}</b></div>
        <div class="tile"><span>Adresses traitées</span><b>${M.stops}</b></div>
        <div class="tile"><span>Kilomètres retenus</span><b>${num(M.km)}</b></div>
        <div class="tile accent"><span>Indemnité ${M.unvalidated ? 'estimée' : ''}</span><b>${fmtEur(M.amount)}</b></div>
      </div>
      ${M.unvalidated ? `<p class="note warn-txt">${M.unvalidated} tournée(s) du mois pas encore validée(s) par l’étude : le montant est provisoire.</p>` : ''}
      ${late ? `<p class="note warn-txt">${late} tournée(s) planifiée(s) dans le passé n’ont pas été réalisées.</p>` : ''}
    </section>

    <section class="card">
      <div class="row between"><h3>Kilomètres par mois · ${year}</h3><span class="muted small">Cumul : <b>${num(kmYear)} km</b> · ${fmtEur(amountYear)}</span></div>
      ${barChart(months, f.month, Math.min(view.clientWidth, 1100) - 44)}
      <details class="chart-table"><summary>Voir les données</summary>
        <table class="table"><thead><tr><th>Mois</th><th class="r">Tournées</th><th class="r">Km retenus</th></tr></thead>
        <tbody>${months.map((m) => `<tr><td>${monthLabel(m.ym)}</td><td class="r">${m.n}</td><td class="r">${num(m.km)}</td></tr>`).join('')}</tbody></table>
      </details>
    </section>

    <section class="card">
      <h3>Tournées du mois</h3>
      <div class="tour-list">${M.inMonth.map((t) => tourRow(t)).join('') || '<p class="muted empty-sm">Aucune tournée terminée ce mois-ci.</p>'}</div>
      ${upcoming.length ? `<h3 class="mt">À venir</h3><div class="tour-list">${upcoming.map((t) => tourRow(t, { start: true })).join('')}</div>` : ''}
    </section>`;
  $('#d-agent')?.addEventListener('change', (e) => { f.agent = e.target.value; go('bilan'); });
  $('#d-month').addEventListener('change', (e) => { f.month = e.target.value || monthISO(); go('bilan'); });
  $('#d-print').addEventListener('click', (e) => guard(() => printStatement(p.id, f.month), e.target));
  $('#d-pdf').addEventListener('click', (e) => guard(() => pdfStatement(p.id, f.month), e.target));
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

// Données du relevé mensuel, mises en forme pour le PDF.
async function statementData(agentId, ym) {
  const p = profile(agentId) || S.me;
  const year = ym.slice(0, 4);
  const tours = await api.listTours({ agentId, from: `${year}-01-01`, to: monthEnd(ym), status: 'done' });
  const M = agentMonth(tours, p, ym);
  const B = bareme();
  const row = rowFor(p.fiscal_hp, B);
  const stops = M.inMonth.length ? await api.listStops(M.inMonth.map((t) => t.id)) : [];
  const STOP_NOTE = { absent: ' (absent)', postponed: ' (reportée)', pending: ' (non traitée)' };
  const addresses = (t) => stops.filter((x) => x.tour_id === t.id).sort((a, b) => a.position - b.position)
    .map((x, i) => `${i + 1}. ${x.label}${STOP_NOTE[x.status] || ''}`).join('\n') || '-';
  const trajet = (t) => `${placeName(t.options?.start) || 'Libre'}${t.options?.end ? ` > ${placeName(t.options.end)}` : t.options?.roundtrip ? ' > retour' : ''}`;
  return {
    office: { initials: brandInitials(), name: brandName(), sub: brandSub(), address: office()?.label || '' },
    month: monthLabel(ym),
    agent: { name: p.full_name, email: p.email || '', vehicle: p.vehicle || '-', power: `${p.fiscal_hp} CV${p.electric ? ' - 100 % électrique' : ''}` },
    rows: M.inMonth.map((t) => [
      new Date(t.tour_date + 'T12:00').toLocaleDateString('fr-FR'), trajet(t), addresses(t), `${t.stops_done ?? 0}/${t.stops_count ?? 0}`,
      t.planned_km != null ? num(t.planned_km) : '-', num(kmRetained(t)),
    ]),
    totalLabel: `Total du mois · ${M.inMonth.length} tournée(s)`, totalStops: String(M.stops), totalKm: `${num(M.km)} km`,
    calc: [
      [`Kilomètres cumulés en ${year} avant ce mois`, `${num(M.before)} km`],
      ['Kilomètres du mois', `${num(M.km)} km`],
      [`Barème : ${B.label} ${B.year}, ${row.cv} CV${row.cv === 7 ? ' et +' : ''}${p.electric ? `, +${Math.round((B.electric_bonus || 0) * 100)} % électrique` : ''}`,
        `jusqu'à 5 000 km : d x ${row.a1} · 5 001 à 20 000 km : d x ${row.a2} + ${row.b2} · au-delà : d x ${row.a3}`],
    ],
    amountLabel: `Indemnité du mois${M.unvalidated ? ' (provisoire)' : ''}`, amount: fmtEur(M.amount),
    notes: [
      ...(M.unvalidated ? [`${M.unvalidated} tournée(s) en attente de validation par l'étude : montant provisoire.`] : []),
      "Indemnité du mois = barème(cumul annuel en fin de mois) - barème(cumul annuel en début de mois).",
    ],
    generated: `Document généré le ${new Date().toLocaleDateString('fr-FR')} à ${fmtTime(new Date())}.`,
    fileName: `Releve-km-${p.full_name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '-')}-${ym}.pdf`,
  };
}
async function pdfStatement(agentId, ym) {
  const d = await statementData(agentId, ym);
  const { downloadStatements } = await import('./pdf.js');
  await downloadStatements([d], d.fileName);
  toast('Relevé PDF téléchargé', 'ok');
}
async function pdfAllStatements(ym) {
  const list = [];
  for (const p of S.profiles.filter((x) => x.active)) {
    const d = await statementData(p.id, ym);
    if (d.rows.length) list.push(d);
  }
  if (!list.length) return toast('Aucune tournée terminée ce mois-ci.', 'error');
  const { downloadStatements } = await import('./pdf.js');
  await downloadStatements(list, `Releves-km-${ym}.pdf`);
  toast(`${list.length} relevé(s) dans un seul PDF`, 'ok');
}

// Relevé mensuel imprimable (agent ou admin) : détail des tournées, calcul de l'indemnité, signatures.
async function printStatement(agentId, ym) {
  const p = profile(agentId) || S.me;
  const year = ym.slice(0, 4);
  const tours = await api.listTours({ agentId, from: `${year}-01-01`, to: monthEnd(ym), status: 'done' });
  const M = agentMonth(tours, p, ym);
  const B = bareme();
  const row = rowFor(p.fiscal_hp, B);
  const D = await statementData(agentId, ym);
  const sheet = document.createElement('div');
  sheet.id = 'print-sheet';
  sheet.innerHTML = `
    <header class="ps-head">
      ${sealHtml(brandInitials())}
      <div><div class="ps-name">${esc(brandName())}</div><div class="ps-sub">${esc(brandSub())}</div>${office() ? `<div class="ps-sub">${esc(office().label)}</div>` : ''}</div>
    </header>
    <h1>Relevé des indemnités kilométriques</h1>
    <p class="ps-month">${monthLabel(ym)}</p>
    <table class="ps-info">
      <tr><th>Agent</th><td>${esc(p.full_name)}</td><th>Véhicule</th><td>${esc(p.vehicle || '—')}</td></tr>
      <tr><th>E-mail</th><td>${esc(p.email || '')}</td><th>Puissance fiscale</th><td>${p.fiscal_hp} CV${p.electric ? ' · 100 % électrique' : ''}</td></tr>
    </table>
    <table class="ps-table">
      <thead><tr><th>Date</th><th>Trajet</th><th>Adresses</th><th class="r">Visites</th><th class="r">Km prévus</th><th class="r">Km retenus</th></tr></thead>
      <tbody>${D.rows.map((r) => `<tr>
        <td>${esc(r[0])}</td><td>${esc(r[1])}</td>
        <td class="ps-addr">${r[2].split('\n').map(esc).join('<br>')}</td>
        <td class="r">${esc(r[3])}</td><td class="r">${esc(r[4])}</td><td class="r"><b>${esc(r[5])}</b></td></tr>`).join('') || '<tr><td colspan="6" class="center">Aucune tournée terminée ce mois-ci.</td></tr>'}
      </tbody>
      <tfoot><tr><td colspan="3">Total du mois · ${M.inMonth.length} tournée(s)</td><td class="r">${M.stops}</td><td></td><td class="r"><b>${num(M.km)} km</b></td></tr></tfoot>
    </table>
    <table class="ps-calc">
      <tr><th>Kilomètres cumulés en ${year} avant ce mois</th><td class="r">${num(M.before)} km</td></tr>
      <tr><th>Kilomètres du mois</th><td class="r">${num(M.km)} km</td></tr>
      <tr><th>Barème appliqué (${esc(B.label)} ${esc(B.year)}, ${row.cv} CV${row.cv === 7 ? ' et +' : ''})</th><td class="r small">≤ 5 000 km : d × ${row.a1} · 5 001–20 000 km : d × ${row.a2} + ${row.b2} · &gt; 20 000 km : d × ${row.a3}${p.electric ? ` · +${Math.round((B.electric_bonus || 0) * 100)} % électrique` : ''}</td></tr>
      <tr class="total"><th>Indemnité du mois${M.unvalidated ? ' (provisoire)' : ''}</th><td class="r">${fmtEur(M.amount)}</td></tr>
    </table>
    ${M.unvalidated ? `<p class="ps-note">${M.unvalidated} tournée(s) en attente de validation par l’étude : montant provisoire.</p>` : ''}
    <p class="ps-note">Indemnité du mois = barème(cumul annuel en fin de mois) − barème(cumul annuel en début de mois).</p>
    <div class="ps-sign">
      <div><b>L’agent</b><span>Date et signature</span></div>
      <div><b>Pour l’étude</b><span>Date, signature et cachet</span></div>
    </div>
    <p class="ps-foot">Document généré le ${new Date().toLocaleDateString('fr-FR')} à ${fmtTime(new Date())}.</p>`;
  document.getElementById('print-sheet')?.remove();
  document.body.appendChild(sheet);
  document.body.classList.add('printing-sheet');
  const prevTitle = document.title;
  document.title = `Releve-km-${p.full_name.replace(/\s+/g, '-')}-${ym}`;
  const cleanup = () => { document.body.classList.remove('printing-sheet'); sheet.remove(); document.title = prevTitle; window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  setTimeout(() => window.print(), 50);
}

// ================================================================ ADMINISTRATION
async function viewAdmin(view) {
  view.innerHTML = `
    <details class="card fold" open id="a-live"><summary><h2>Tournées en cours</h2></summary><div class="body"></div></details>
    <details class="card fold" open id="a-report"><summary><h2>Rapport mensuel des indemnités kilométriques</h2></summary><div class="body"></div></details>
    <details class="card fold" id="a-users"><summary><h2>Agents &amp; invitations</h2></summary><div class="body"></div></details>
    <details class="card fold" id="a-settings"><summary><h2>Paramètres de l’étude &amp; barème</h2></summary><div class="body"></div></details>`;
  await Promise.all([adminLive(), adminReport(), adminUsers(), adminSettings()]);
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
  const rows = S.profiles.map((p) => {
    const mine = tours.filter((t) => t.agent_id === p.id);
    const inMonth = mine.filter((t) => t.tour_date.startsWith(ym));
    const before = mine.filter((t) => t.tour_date < ym + '-01').reduce((s, t) => s + kmRetained(t), 0);
    const km = inMonth.reduce((s, t) => s + kmRetained(t), 0);
    const unvalidated = inMonth.filter((t) => t.validated_km == null).length;
    return { p, inMonth, before, km, unvalidated, amount: monthAmount(before, km, p.fiscal_hp, B, p.electric) };
  }).filter((r) => r.inMonth.length || r.p.active);
  const tot = rows.reduce((a, r) => ({ km: a.km + r.km, amount: a.amount + r.amount, n: a.n + r.inMonth.length }), { km: 0, amount: 0, n: 0 });
  S.lastReport = { ym, rows };

  el.innerHTML = `
    <div class="row gap wrap end">
      <label>Mois<input type="month" id="r-month" value="${ym}"></label>
      <button class="btn" id="r-csv">Exporter CSV</button>
      <button class="btn" id="r-pdf-all">Relevés PDF (tous les agents)</button>
      <button class="btn" id="r-print">Imprimer le rapport</button>
    </div>
    <div class="print-area" id="r-print-area">
      <h3 class="print-only">${esc(brandName())} — Indemnités kilométriques — ${monthLabel(ym)}</h3>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Agent</th><th>Véhicule</th><th class="r">Tournées</th><th class="r">Km du mois</th><th class="r">Cumul ${year} avant</th><th class="r">Indemnité</th></tr></thead>
        <tbody>${rows.map((r) => `
          <tr><td>${esc(r.p.full_name)}${r.unvalidated ? `<br><small class="warn-txt">${r.unvalidated} tournée(s) non validée(s)</small>` : ''}</td>
          <td>${esc(r.p.vehicle || '—')}<br><small class="muted">${r.p.fiscal_hp} CV${r.p.electric ? ' · élec. +' + Math.round((B.electric_bonus || 0) * 100) + ' %' : ''}</small></td>
          <td class="r">${r.inMonth.length}</td><td class="r">${num(r.km)}</td><td class="r">${num(r.before, 0)}</td><td class="r"><b>${fmtEur(r.amount)}</b><br><span class="no-print"><button class="btn link sm" data-pdf="${r.p.id}">PDF</button> · <button class="btn link sm" data-statement="${r.p.id}">Imprimer</button></span></td></tr>`).join('')}
        </tbody>
        <tfoot><tr><td colspan="2">Total</td><td class="r">${tot.n}</td><td class="r">${num(tot.km)}</td><td></td><td class="r"><b>${fmtEur(tot.amount)}</b></td></tr></tfoot>
      </table></div>
      <p class="muted small">Calcul : ${esc(B.label)} ${esc(B.year)}, appliqué au cumul annuel de chaque agent (indemnité du mois = barème(cumul fin de mois) − barème(cumul début de mois)). Km retenus = km validés, à défaut km GPS, à défaut km prévus.</p>
    </div>`;
  $('#r-month').addEventListener('change', (e) => { S.reportMonth = e.target.value || monthISO(); guard(adminReport); });
  $$('[data-statement]', el).forEach((b) => b.addEventListener('click', () => guard(() => printStatement(b.dataset.statement, ym), b)));
  $$('[data-pdf]', el).forEach((b) => b.addEventListener('click', () => guard(() => pdfStatement(b.dataset.pdf, ym), b)));
  $('#r-pdf-all').addEventListener('click', (e) => guard(() => pdfAllStatements(ym), e.target));
  $('#r-csv').addEventListener('click', () => exportCsv(ym, rows, tours.filter((t) => t.tour_date.startsWith(ym))));
  $('#r-print').addEventListener('click', () => { document.body.classList.add('printing-report'); window.print(); setTimeout(() => document.body.classList.remove('printing-report'), 500); });
}

function exportCsv(ym, rows, tours) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const n = (v) => String((+v || 0).toFixed(2)).replace('.', ',');
  const lines = [
    ['Synthèse', monthLabel(ym)].map(q).join(';'),
    ['Agent', 'E-mail', 'Véhicule', 'CV', 'Électrique', 'Tournées', 'Km du mois', 'Cumul avant', 'Indemnité (€)'].map(q).join(';'),
    ...rows.map((r) => [q(r.p.full_name), q(r.p.email), q(r.p.vehicle), r.p.fiscal_hp, r.p.electric ? 'oui' : 'non', r.inMonth.length, n(r.km), n(r.before), n(r.amount)].join(';')),
    '',
    ['Détail des tournées'].map(q).join(';'),
    ['Date', 'Agent', 'Adresses traitées', 'Km prévus', 'Km GPS', 'Km validés', 'Km retenus', 'Source', 'Commentaire'].map(q).join(';'),
    ...tours.sort((a, b) => a.tour_date.localeCompare(b.tour_date)).map((t) => [t.tour_date, q(nameOf(t.agent_id)), `${t.stops_done}/${t.stops_count}`, n(t.planned_km), n(t.tracked_km), t.validated_km == null ? '' : n(t.validated_km), n(kmRetained(t)), kmSource(t), q(t.validation_note)].join(';')),
  ];
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `indemnites-km-${ym}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function adminUsers() {
  const el = $('#a-users .body');
  S.profiles = await api.listProfiles();
  el.innerHTML = `
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Nom</th><th>Rôle</th><th>Véhicule</th><th>Statut</th><th></th></tr></thead>
      <tbody>${S.profiles.map((p) => `
        <tr class="${p.active ? '' : 'inactive'}"><td>${esc(p.full_name)}<br><small class="muted">${esc(p.email)}</small></td>
        <td>${p.role === 'admin' ? 'Admin' : 'Agent'}</td>
        <td>${esc(p.vehicle || '—')}<br><small class="muted">${p.fiscal_hp} CV${p.electric ? ' · élec.' : ''}</small></td>
        <td>${!p.active ? 'Désactivé' : p.status === 'invited' ? 'Invité' : 'Actif'}</td>
        <td class="row gap wrap"><button class="btn sm" data-edit="${p.id}">Modifier</button>${p.status === 'invited' && p.active && api.mode !== 'demo' ? `<button class="btn sm ghost" data-resend="${esc(p.email)}" data-name="${esc(p.full_name)}">Renvoyer</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>

    <form id="invite" class="invite">
      <h3>Inviter un agent</h3>
      <p class="muted small">L’agent reçoit un e-mail d’invitation, choisit son mot de passe et accède directement à ses tournées. Si l’e-mail ne peut pas partir, l’application vous donne le lien à lui transmettre.</p>
      <div class="grid2">
        <label>Nom complet<input name="full_name" required></label>
        <label>E-mail<input type="email" name="email" required></label>
        <label>Véhicule<input name="vehicle" placeholder="ex. Renault Clio"></label>
        <label>Puissance fiscale (CV)<input type="number" name="fiscal_hp" min="1" max="20" value="5" required></label>
        <label>Rôle<select name="role"><option value="agent">Agent</option><option value="admin">Administrateur</option></select></label>
        <label class="check pad"><input type="checkbox" name="electric"> Véhicule 100 % électrique</label>
      </div>
      <button class="btn primary">Envoyer l’invitation</button>
    </form>`;
  $$('[data-edit]', el).forEach((b) => b.addEventListener('click', () => editUser(b.dataset.edit)));
  $$('[data-resend]', el).forEach((b) => b.addEventListener('click', () => guard(async () => {
    const r = await api.invite({ email: b.dataset.resend, resend: true });
    if (r?.link) showInviteLink(b.dataset.resend, b.dataset.name, r.link);
    else toast(`Invitation renvoyée à ${b.dataset.resend}`, 'ok');
  }, b)));
  $('#invite').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    guard(async () => {
      const r = await api.invite({
        full_name: f.get('full_name').trim(), email: f.get('email').trim(), vehicle: f.get('vehicle').trim(),
        fiscal_hp: +f.get('fiscal_hp'), role: f.get('role'), electric: !!f.get('electric'),
      });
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
        <label>Véhicule<input name="vehicle" value="${esc(p.vehicle || '')}"></label>
        <label>Puissance fiscale (CV)<input type="number" name="fiscal_hp" min="1" max="20" value="${p.fiscal_hp}" required></label>
        <label>Rôle<select name="role" ${self ? 'disabled' : ''}><option value="agent" ${p.role === 'agent' ? 'selected' : ''}>Agent</option><option value="admin" ${p.role === 'admin' ? 'selected' : ''}>Administrateur</option></select></label>
        <label class="check pad"><input type="checkbox" name="electric" ${p.electric ? 'checked' : ''}> Véhicule 100 % électrique</label>
      </div>
      <label>Domicile <small class="muted">(point de départ possible des tournées ; visible uniquement par l’agent et l’administration)</small>
        <div class="search">
          <input type="search" id="u-home" value="${esc(home?.label || '')}" placeholder="Adresse du domicile" autocomplete="off">
          <ul class="suggest" id="u-home-sug" hidden></ul>
        </div>
      </label>
      <label class="check"><input type="checkbox" name="active" ${p.active ? 'checked' : ''} ${self ? 'disabled' : ''}> Compte actif</label>
      <button class="btn primary">Enregistrer</button>
    </form>`);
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
    const patch = { full_name: f.get('full_name').trim(), vehicle: f.get('vehicle').trim(), fiscal_hp: +f.get('fiscal_hp'), electric: !!f.get('electric') };
    if (!self) { patch.role = f.get('role'); patch.active = !!f.get('active'); }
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
