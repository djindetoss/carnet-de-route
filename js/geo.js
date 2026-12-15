import { CONFIG } from './config.js';

// ---------- Adresses (Base Adresse Nationale) ----------
export async function searchAddress(q, near) {
  if (!q || q.trim().length < 3) return [];
  const u = new URL('https://api-adresse.data.gouv.fr/search/');
  u.searchParams.set('q', q.trim());
  u.searchParams.set('limit', '6');
  if (near) {
    u.searchParams.set('lat', near.lat);
    u.searchParams.set('lon', near.lon);
  }
  const r = await fetch(u);
  if (!r.ok) throw new Error("Service d'adresses indisponible");
  const j = await r.json();
  return j.features.map((f) => ({
    label: f.properties.label,
    lat: f.geometry.coordinates[1],
    lon: f.geometry.coordinates[0],
    score: f.properties.score,
  }));
}

// ---------- Distances ----------
export function haversine(a, b) {
  const R = 6371.0088;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h)); // km
}

const coordStr = (pts) => pts.map((p) => `${(+p.lon).toFixed(6)},${(+p.lat).toFixed(6)}`).join(';');

async function osrmTable(points) {
  const r = await fetch(`${CONFIG.OSRM_URL}/table/v1/driving/${coordStr(points)}?annotations=duration,distance`);
  if (!r.ok) throw new Error('OSRM table ' + r.status);
  const j = await r.json();
  if (j.code !== 'Ok') throw new Error('OSRM ' + j.code);
  return { dur: j.durations, dist: j.distances };
}

function fallbackTable(points) {
  const dist = points.map((a) => points.map((b) => haversine(a, b) * 1300)); // m, ×1,3 pour la route
  const dur = dist.map((row) => row.map((m) => (m / 1000 / 40) * 3600)); // 40 km/h moyen
  return { dist, dur, approximate: true };
}

export async function routeThrough(points) {
  try {
    const r = await fetch(`${CONFIG.OSRM_URL}/route/v1/driving/${coordStr(points)}?overview=full&geometries=geojson`);
    const j = await r.json();
    if (j.code !== 'Ok') throw new Error(j.code);
    const route = j.routes[0];
    return {
      km: route.distance / 1000,
      min: route.duration / 60,
      geojson: route.geometry,
      legs: route.legs.map((l) => ({ km: l.distance / 1000, min: l.duration / 60 })),
    };
  } catch {
    const legs = [];
    for (let i = 0; i < points.length - 1; i++) {
      const km = haversine(points[i], points[i + 1]) * 1.3;
      legs.push({ km, min: (km / 40) * 60 });
    }
    return {
      km: legs.reduce((s, l) => s + l.km, 0),
      min: legs.reduce((s, l) => s + l.min, 0),
      geojson: { type: 'LineString', coordinates: points.map((p) => [p.lon, p.lat]) },
      legs,
      approximate: true,
    };
  }
}

// ---------- Optimisation de l'ordre de passage ----------
// cost : matrice n×n ; start / end : index fixés (ou null) ; roundtrip : retour au point de départ.
export function solveOrder(cost, { start = null, end = null, roundtrip = false } = {}) {
  const n = cost.length;
  const fixed = new Set([start, end].filter((x) => x != null));
  const free = [...Array(n).keys()].filter((i) => !fixed.has(i));
  const seqOf = (mid) => [...(start != null ? [start] : []), ...mid, ...(end != null && end !== start ? [end] : [])];
  const total = (mid) => {
    const s = seqOf(mid);
    let c = 0;
    for (let i = 0; i < s.length - 1; i++) c += cost[s[i]][s[i + 1]];
    if (roundtrip && s.length > 1) c += cost[s[s.length - 1]][s[0]];
    return c;
  };

  if (free.length <= 9) {
    // Exhaustif (Heap) : optimal garanti jusqu'à 9 adresses libres.
    const a = free.slice();
    let best = a.slice();
    let bestC = total(a);
    const c = new Array(a.length).fill(0);
    let i = 0;
    while (i < a.length) {
      if (c[i] < i) {
        const k = i % 2 === 0 ? 0 : c[i];
        [a[k], a[i]] = [a[i], a[k]];
        const t = total(a);
        if (t < bestC) { bestC = t; best = a.slice(); }
        c[i]++;
        i = 0;
      } else {
        c[i] = 0;
        i++;
      }
    }
    return seqOf(best);
  }

  // Heuristique : plus proche voisin depuis plusieurs départs + 2-opt + or-opt.
  let best = null;
  let bestC = Infinity;
  const seeds = start != null ? [start] : free.slice(0, 12);
  for (const seed of seeds) {
    const left = new Set(free);
    const mid = [];
    let cur = seed;
    if (start == null) { mid.push(seed); left.delete(seed); }
    while (left.size) {
      let nx = null, nc = Infinity;
      for (const j of left) if (cost[cur][j] < nc) { nc = cost[cur][j]; nx = j; }
      mid.push(nx); left.delete(nx); cur = nx;
    }
    let curC = total(mid);
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 0; i < mid.length - 1; i++) {
        for (let j = i + 1; j < mid.length; j++) {
          const cand = [...mid.slice(0, i), ...mid.slice(i, j + 1).reverse(), ...mid.slice(j + 1)];
          const t = total(cand);
          if (t + 1e-9 < curC) { mid.splice(0, mid.length, ...cand); curC = t; improved = true; }
        }
      }
      for (let i = 0; i < mid.length; i++) {
        for (let j = 0; j < mid.length; j++) {
          if (i === j) continue;
          const cand = mid.slice();
          const [x] = cand.splice(i, 1);
          cand.splice(j, 0, x);
          const t = total(cand);
          if (t + 1e-9 < curC) { mid.splice(0, mid.length, ...cand); curC = t; improved = true; }
        }
      }
    }
    if (curC < bestC) { bestC = curC; best = mid.slice(); }
  }
  return seqOf(best);
}

// visits : [{label,lat,lon,...}].
// start : point de départ fixe hors visites (étude, domicile) ou null.
// end : point d'arrivée fixe hors visites (étude, domicile) ou null.
// options : roundtrip (retour au point de départ), firstIsStart / lastIsEnd (1re / dernière visite imposées).
export async function planTour(visits, { start = null, end = null, roundtrip = false, firstIsStart = false, lastIsEnd = false } = {}) {
  const v = visits.slice();
  let startPt = start;
  let endPt = roundtrip ? null : end;
  if (!startPt && firstIsStart && v.length) startPt = v.shift();
  if (!endPt && lastIsEnd && !roundtrip && v.length) endPt = v.pop();

  const pts = [...(startPt ? [startPt] : []), ...v, ...(endPt ? [endPt] : [])];
  const sIdx = startPt ? 0 : null;
  const eIdx = endPt ? pts.length - 1 : null;

  let table;
  try { table = pts.length > 1 ? await osrmTable(pts) : { dur: [[0]], dist: [[0]] }; }
  catch { table = fallbackTable(pts); }
  const cost = table.dur.map((row, i) => row.map((x, j) => (x == null ? fallbackTable([pts[i], pts[j]]).dur[0][1] : x)));

  const seq = solveOrder(cost, { start: sIdx, end: eIdx, roundtrip });
  const ordered = seq.map((i) => pts[i]);
  const routePts = roundtrip ? [...ordered, ordered[0]] : ordered;
  const route = await routeThrough(routePts);

  // Les visites seules (sans les points fixes « étude » / « domicile »), dans l'ordre optimisé.
  const fixedEnd = roundtrip ? null : end;
  const orderedVisits = ordered.filter((p) => p !== start && p !== fixedEnd);
  return { ordered, orderedVisits, start: start || null, end: fixedEnd || null, roundtrip, ...route, approximate: route.approximate || table.approximate };
}

// ---------- Liens de navigation ----------
export function navLinks(p) {
  const ll = `${p.lat},${p.lon}`;
  return {
    google: `https://www.google.com/maps/dir/?api=1&destination=${ll}&travelmode=driving`,
    waze: `https://waze.com/ul?ll=${ll}&navigate=yes`,
    apple: `https://maps.apple.com/?daddr=${ll}&dirflg=d`,
  };
}

// ---------- Suivi GPS ----------
// Points stockés sous forme compacte [lat, lon, timestamp_s, précision_m].
export class Tracker {
  constructor({ key, onUpdate }) {
    this.key = key;
    this.onUpdate = onUpdate || (() => {});
    this.watchId = null;
    this.paused = false;
    this.last = null; // dernière position brute (même non retenue)
    this.error = null;
    this.wakeLock = null;
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    this.points = saved?.points || [];
    this.km = saved?.km || 0;
    this._onVis = () => { if (document.visibilityState === 'visible' && this.running) this._lock(); };
  }

  get running() { return this.watchId != null || this._sim != null; }

  seed(points, km) {
    if (!this.points.length && points?.length) { this.points = points; this.km = km || 0; this._save(); }
  }

  start() {
    if (this.running) return;
    if (!('geolocation' in navigator)) { this.error = 'GPS indisponible sur cet appareil'; this.onUpdate(this); return; }
    this.watchId = navigator.geolocation.watchPosition(
      (pos) => this._push(pos.coords.latitude, pos.coords.longitude, pos.timestamp, pos.coords.accuracy),
      (err) => { this.error = err.code === 1 ? 'Accès à la position refusé' : 'Signal GPS indisponible'; this.onUpdate(this); },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 },
    );
    document.addEventListener('visibilitychange', this._onVis);
    this._lock();
  }

  stop() {
    if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    if (this._sim) { clearInterval(this._sim); this._sim = null; }
    document.removeEventListener('visibilitychange', this._onVis);
    this.wakeLock?.release?.().catch(() => {});
    this.wakeLock = null;
  }

  clear() { localStorage.removeItem(this.key); }

  async _lock() {
    try { if ('wakeLock' in navigator) this.wakeLock = await navigator.wakeLock.request('screen'); } catch { /* ignoré */ }
  }

  _push(lat, lon, ts, acc) {
    this.error = null;
    this.last = { lat, lon, acc, ts };
    if (this.paused) return this.onUpdate(this);
    if (acc > 60) return this.onUpdate(this); // précision insuffisante
    const t = Math.round(ts / 1000);
    const prev = this.points[this.points.length - 1];
    if (prev) {
      const d = haversine({ lat: prev[0], lon: prev[1] }, { lat, lon });
      const dt = Math.max(1, t - prev[2]);
      if (d * 1000 < Math.max(15, acc * 0.6)) return this.onUpdate(this); // bruit GPS à l'arrêt
      if ((d / dt) * 3600 > 180) return this.onUpdate(this); // saut aberrant
      this.km += d;
    }
    this.points.push([+lat.toFixed(6), +lon.toFixed(6), t, Math.round(acc)]);
    this._save();
    this.onUpdate(this);
  }

  _save() { localStorage.setItem(this.key, JSON.stringify({ points: this.points, km: this.km })); }

  // Mode démo : simule un déplacement le long d'un tracé GeoJSON.
  simulate(coords, stepMs = 400) {
    if (this._sim) return;
    let i = 0;
    let t = Date.now();
    this._sim = setInterval(() => {
      if (i >= coords.length) { clearInterval(this._sim); this._sim = null; return; }
      const [lon, lat] = coords[i];
      t += 20000;
      this._push(lat, lon, t, 8);
      i += Math.max(1, Math.floor(coords.length / 400));
    }, stepMs);
  }
}

// Recalcule la distance d'une trace en remplaçant les « trous » GPS (> 800 m en ligne droite)
// par la distance routière correspondante.
export async function gapFilledKm(points) {
  if (!points || points.length < 2) return 0;
  let km = 0;
  for (let i = 1; i < points.length; i++) {
    const a = { lat: points[i - 1][0], lon: points[i - 1][1] };
    const b = { lat: points[i][0], lon: points[i][1] };
    const d = haversine(a, b);
    if (d > 0.8) {
      try {
        const r = await routeThrough([a, b]);
        km += r.approximate ? d * 1.3 : Math.max(d, r.km);
      } catch { km += d * 1.3; }
    } else km += d;
  }
  return km;
}
