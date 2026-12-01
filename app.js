// Traffic Check: live drive times Office -> Home on 2-3 preferred routes.
//
// Everything personal (API key, addresses, routes) lives in this browser's
// localStorage. The site itself holds no personal data, so the repo can be public.
//
// Google bills two kinds of request differently (see README > Cost):
//   - ETA check (traffic-aware drive time): "Compute Routes Pro", 5,000 free/month
//   - Traffic-colored route line (TRAFFIC_ON_POLYLINE): "Enterprise", 1,000 free/month
// So drive times refresh on every check, but the colored lines refresh at most
// every TRAFFIC_REFRESH_MS. That keeps a full 4:30-6:00 window, every weekday,
// inside both free tiers.

const DEMO = new URLSearchParams(location.search).has('demo');
const NS = DEMO ? 'trafficCheck.demo.' : 'trafficCheck.';
const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const TRAFFIC_REFRESH_MS = 10 * 60_000;
const MAX_ROUTES = 3;
const LETTERS = ['A', 'B', 'C'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SPEED = {
  NORMAL: { label: 'Clear', color: '--good' },
  SLOW: { label: 'Slow', color: '--warning' },
  TRAFFIC_JAM: { label: 'Jammed', color: '--critical' },
  UNKNOWN: { label: 'No traffic data', color: '--unknown' },
};

const $ = (sel) => document.querySelector(sel);

// ---------------------------------------------------------------- storage

const store = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(NS + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(NS + key, JSON.stringify(value));
    } catch (err) {
      console.warn('Could not save', key, err);
    }
  },
  del(key) {
    localStorage.removeItem(NS + key);
  },
  clearAll() {
    Object.keys(localStorage).filter((k) => k.startsWith(NS)).forEach((k) => localStorage.removeItem(k));
  },
};

// ---------------------------------------------------------------- small helpers

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  appendKids(el, kids);
  return el;
}

const SVGNS = 'http://www.w3.org/2000/svg';
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
  appendKids(el, kids);
  return el;
}

function appendKids(el, kids) {
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
}

const uid = () => Math.random().toString(36).slice(2, 9);
const mins = (sec) => Math.round(sec / 60);
const miles = (m) => (m / 1609.344).toFixed(1);
const hm = (str) => {
  const [hh, mm] = str.split(':').map(Number);
  return hh * 60 + mm;
};
const fmtClock = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const shortClock = (d) => `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monthKey = (d) => dayKey(d).slice(0, 7);
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const seriesVar = (i) => `var(--series-${i + 1})`;

// Demo mode pretends it is 5:12 PM so the live-window behavior is visible any time of day.
const demoOffset = (() => {
  if (!DEMO) return 0;
  const real = new Date();
  const fake = new Date(real);
  fake.setHours(17, 12, 0, 0);
  return fake - real;
})();
const now = () => new Date(Date.now() + demoOffset);

const b64url = {
  encode(str) {
    let bin = '';
    for (const byte of new TextEncoder().encode(str)) bin += String.fromCharCode(byte);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode(str) {
    const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  },
};

// ---------------------------------------------------------------- config

function defaultConfig() {
  return {
    apiKey: '',
    office: '',
    home: '',
    routes: [
      { id: uid(), name: '', via: [] },
      { id: uid(), name: '', via: [] },
    ],
    window: { start: '16:30', end: '18:00', days: [1, 2, 3, 4, 5] },
    intervalMin: 5,
    marginMin: 2,
  };
}

function normalizeConfig(c) {
  const d = defaultConfig();
  if (!c || typeof c !== 'object') return d;
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const num = (v, lo, hi, def) => {
    const n = Number(v);
    return Number.isFinite(n) && String(v).trim() !== '' ? Math.min(hi, Math.max(lo, Math.round(n))) : def;
  };
  const time = (v, def) => (typeof v === 'string' && /^\d{2}:\d{2}/.test(v) ? v.slice(0, 5) : def);
  const routes = Array.isArray(c.routes)
    ? c.routes.slice(0, MAX_ROUTES).map((r) => ({
        id: str(r?.id) || uid(),
        name: str(r?.name),
        via: (Array.isArray(r?.via) ? r.via : []).map(str).filter(Boolean).slice(0, 10),
      }))
    : d.routes;
  const days = Array.isArray(c.window?.days)
    ? [...new Set(c.window.days.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort()
    : d.window.days;
  return {
    apiKey: str(c.apiKey),
    office: str(c.office),
    home: str(c.home),
    routes: routes.length ? routes : d.routes,
    window: { start: time(c.window?.start, d.window.start), end: time(c.window?.end, d.window.end), days },
    intervalMin: num(c.intervalMin, 2, 30, d.intervalMin),
    marginMin: num(c.marginMin, 0, 15, d.marginMin),
  };
}

const isConfigured = (c) => !!(c && c.office && c.home && c.routes.length && (DEMO || c.apiKey));
const routeSig = (c) => JSON.stringify([c.office, c.home, c.routes.map((r) => [r.id, r.via])]);
const routeIndex = (id) => state.config.routes.findIndex((r) => r.id === id);
const routeName = (i) => state.config.routes[i]?.name || `Route ${LETTERS[i]}`;

function windowBounds(cfg, d = now()) {
  const start = new Date(d);
  start.setHours(0, hm(cfg.window.start), 0, 0);
  const end = new Date(d);
  end.setHours(0, hm(cfg.window.end), 0, 0);
  return { start, end, activeDay: cfg.window.days.includes(d.getDay()) };
}

function daysText(days) {
  const key = days.join(',');
  if (key === '1,2,3,4,5') return 'weekdays';
  if (key === '0,1,2,3,4,5,6') return 'every day';
  if (key === '0,6') return 'weekends';
  return days.map((n) => DAY_NAMES[n]).join(', ');
}

// ---------------------------------------------------------------- state

const state = {
  config: null,
  // last: { fetchedAt, sig, routes: [{ id, duration, staticDuration, distance, poly, runs, geometryAt, description, warnings, error }] }
  last: null,
  // history: { day, sig, points: [{ t, d: { [routeId]: seconds } }] }
  history: null,
  busy: false,
  error: null,
  lastAttemptAt: null,
  nextAt: null,
  selectedId: null,
  showTraffic: false,
};

function loadHistory() {
  const today = dayKey(now());
  const sig = state.config ? routeSig(state.config) : '';
  const saved = store.get('history');
  if (saved && saved.day === today && saved.sig === sig && Array.isArray(saved.points)) return saved;
  return { day: today, sig, points: [] };
}

function addHistoryPoint(t, routes) {
  if (state.history.day !== dayKey(new Date(t))) state.history = loadHistory();
  const d = {};
  for (const r of routes) if (r.fresh && r.duration) d[r.id] = r.duration;
  if (!Object.keys(d).length) return;
  state.history.points.push({ t, d });
  if (state.history.points.length > 400) state.history.points.splice(0, state.history.points.length - 400);
  store.set('history', state.history);
}

function bumpUsage(kind) {
  if (DEMO) return;
  const month = monthKey(new Date());
  let u = store.get('usage');
  if (!u || u.month !== month) u = { month, eta: 0, traffic: 0 };
  u[kind] += 1;
  store.set('usage', u);
}

// ---------------------------------------------------------------- Routes API

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const LATLNG = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;
function waypoint(text) {
  const m = text.match(LATLNG);
  return m ? { location: { latLng: { latitude: Number(m[1]), longitude: Number(m[2]) } } } : { address: text };
}

const parseDuration = (v) => (typeof v === 'string' ? parseFloat(v) : Number(v) || 0);

async function fetchRoute(cfg, route, full) {
  const body = {
    origin: waypoint(cfg.office),
    destination: waypoint(cfg.home),
    travelMode: 'DRIVE',
    routingPreference: 'TRAFFIC_AWARE',
  };
  if (route.via.length) body.intermediates = route.via.map((v) => ({ ...waypoint(v), via: true }));
  const fields = ['routes.duration', 'routes.staticDuration', 'routes.distanceMeters'];
  if (full) {
    body.extraComputations = ['TRAFFIC_ON_POLYLINE'];
    body.polylineQuality = 'HIGH_QUALITY';
    fields.push(
      'routes.polyline.encodedPolyline',
      'routes.travelAdvisory.speedReadingIntervals',
      'routes.description',
      'routes.warnings',
    );
  }

  let res;
  try {
    res = await fetch(ROUTES_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': cfg.apiKey,
        'X-Goog-FieldMask': fields.join(','),
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Could not reach Google. Are you offline?', 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(data?.error?.message || `Google returned HTTP ${res.status}`, res.status);
  const r = data?.routes?.[0];
  if (!r) throw new ApiError('Google found no route. Check the addresses and via points in Settings.', res.status);

  const out = {
    duration: parseDuration(r.duration),
    staticDuration: parseDuration(r.staticDuration ?? r.duration),
    distance: r.distanceMeters || 0,
  };
  if (full) {
    out.poly = r.polyline?.encodedPolyline || '';
    out.runs = buildRuns(decodePolyline(out.poly), r.travelAdvisory?.speedReadingIntervals || []);
    out.description = r.description || '';
    out.warnings = Array.isArray(r.warnings) ? r.warnings : [];
  }
  return out;
}

function decodePolyline(str) {
  const out = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let result = 0;
      let shift = 0;
      let b;
      do {
        b = str.charCodeAt(i++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lng += delta;
    }
    out.push([lat / 1e5, lng / 1e5]);
  }
  return out;
}

function haversine([lat1, lng1], [lat2, lng2]) {
  const R = 6371008.8;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

// Turn Google's speed intervals (indexed by polyline point) into runs of equal speed
// with their length in meters. Any stretch Google didn't label counts as UNKNOWN.
function buildRuns(path, intervals) {
  const n = path.length;
  if (n < 2) return [];
  const segSpeed = new Array(n - 1).fill('UNKNOWN');
  for (const iv of intervals) {
    const a = Math.max(0, iv.startPolylinePointIndex ?? 0);
    const b = Math.min(n - 1, iv.endPolylinePointIndex ?? n - 1);
    const speed = SPEED[iv.speed] ? iv.speed : 'UNKNOWN';
    for (let k = a; k < b; k++) segSpeed[k] = speed;
  }
  const runs = [];
  for (let k = 0; k < n - 1; k++) {
    const m = haversine(path[k], path[k + 1]);
    const prev = runs[runs.length - 1];
    if (prev && prev.speed === segSpeed[k]) {
      prev.end = k + 1;
      prev.m += m;
    } else {
      runs.push({ start: k, end: k + 1, speed: segSpeed[k], m });
    }
  }
  runs.forEach((r) => (r.m = Math.round(r.m)));
  return runs;
}

function hintFor(message = '') {
  const m = message.toLowerCase();
  if (m.includes('referer') || m.includes('referrer'))
    return "Your API key's website restriction doesn't include this page. Add this site's address to the key in Google Cloud Console.";
  if (m.includes('api key not valid') || m.includes('api_key_invalid')) return 'The API key looks wrong. Re-paste it in Settings.';
  if (m.includes('billing')) return 'Google requires a billing account on the project, even for free-tier use.';
  if (m.includes('has not been used') || m.includes('disabled') || m.includes('not enabled') || m.includes('blocked'))
    return 'Turn on the Routes API for your Google Cloud project, and allow it in the key\'s API restrictions (README step 2).';
  if (m.includes('quota') || m.includes('rate limit') || m.includes('resource_exhausted'))
    return 'Google says a usage limit was reached. Try again in a few minutes.';
  return '';
}

// ---------------------------------------------------------------- refresh + schedule

async function refresh() {
  const cfg = state.config;
  if (state.busy || !isConfigured(cfg)) return;
  state.busy = true;
  renderStatus();

  const t = now().getTime();
  state.lastAttemptAt = t;
  const sig = routeSig(cfg);
  const last = state.last && state.last.sig === sig ? state.last : null;
  const prevOf = (id) => last?.routes.find((r) => r.id === id) || null;
  const needsLine = (prev) => !prev?.poly || t - (prev.geometryAt || 0) >= TRAFFIC_REFRESH_MS;

  const plan = cfg.routes.map((r) => ({ route: r, prev: prevOf(r.id), full: needsLine(prevOf(r.id)) }));
  const results = await Promise.allSettled(
    plan.map((p, i) => (DEMO ? demoFetch(demoIndex(p.route, i), p.full) : fetchRoute(cfg, p.route, p.full))),
  );

  let okCount = 0;
  const routes = plan.map(({ route, prev, full }, i) => {
    const res = results[i];
    if (res.status === 'fulfilled') {
      okCount++;
      bumpUsage(full ? 'traffic' : 'eta');
      const fresh = { ...res.value, id: route.id, error: null, fresh: true };
      return full ? { ...fresh, geometryAt: t } : { ...prev, ...fresh };
    }
    return { ...(prev || { id: route.id }), error: res.reason?.message || String(res.reason), fresh: false };
  });

  if (okCount === 0) {
    state.error = routes[0].error;
  } else {
    state.error = null;
    state.last = { fetchedAt: t, sig, routes };
    store.set('last', state.last);
    addHistoryPoint(t, routes);
  }

  state.busy = false;
  render();
  scheduleNext();
}

let timer = null;
function scheduleNext() {
  clearTimeout(timer);
  timer = null;
  state.nextAt = null;
  const cfg = state.config;
  if (!isConfigured(cfg)) return renderStatus();

  const t = now().getTime();
  const { start, end, activeDay } = windowBounds(cfg);
  if (activeDay && t < end.getTime()) {
    const lastT = state.lastAttemptAt ?? state.last?.fetchedAt ?? 0;
    let due = t < start.getTime() ? start.getTime() : lastT + cfg.intervalMin * 60_000;
    // One last check right at the end of the window.
    if (due > end.getTime() && lastT < end.getTime() - 60_000) due = end.getTime();
    due = Math.max(due, t);
    if (due <= end.getTime()) {
      state.nextAt = due;
      timer = setTimeout(refresh, due - t);
    }
  }
  renderStatus();
}

function scheduleText() {
  const cfg = state.config;
  const t = now();
  const { start, end, activeDay } = windowBounds(cfg, t);
  const range = `${fmtClock(start)}–${fmtClock(end)}`;
  if (state.busy) return 'Checking traffic…';
  if (!activeDay) return `Auto-checks run ${daysText(cfg.window.days)}, ${range}. Tap Refresh to check now.`;
  if (t < start) return `Auto-checks start at ${fmtClock(start)}.`;
  if (t >= end || !state.nextAt) return `Auto-checks ended at ${fmtClock(end)}. Tap Refresh to check now.`;
  return `Next check ${fmtClock(new Date(state.nextAt))}, every ${cfg.intervalMin} min until ${fmtClock(end)}.`;
}

// ---------------------------------------------------------------- recommendation

function currentRoutes() {
  return state.config.routes.map((rc) => state.last?.routes.find((r) => r.id === rc.id) || { id: rc.id });
}

function recommend(routes) {
  const ok = routes.filter((r) => r.duration && !r.error);
  if (!ok.length) return null;
  const sorted = [...ok].sort((a, b) => a.duration - b.duration);
  const fastest = sorted[0];
  // Routes are listed in order of preference: take the first one that is within the margin of the fastest.
  const pick = ok.find((r) => r.duration - fastest.duration <= state.config.marginMin * 60) || fastest;
  return { pick, fastest, nextBest: sorted.find((r) => r !== pick) || null };
}

const selectedId = (rec) => state.selectedId ?? rec?.pick.id ?? state.config.routes[0]?.id;

function select(id) {
  const rec = recommend(currentRoutes());
  state.selectedId = id === rec?.pick.id ? null : id;
  renderRoutes();
  renderMapPanel();
}

// ---------------------------------------------------------------- rendering

const badge = (i) => h('span', { class: 'badge', style: `background:${seriesVar(i)}`, 'aria-hidden': 'true' }, LETTERS[i]);

function render() {
  document.querySelector('.layout').classList.toggle('setup', !isConfigured(state.config));
  renderBanners();
  renderStatus();
  renderHero();
  renderRoutes();
  renderMapPanel();
  renderTrend();
}

function renderStatus() {
  const cfg = state.config;
  const btn = $('#refreshBtn');
  btn.disabled = state.busy || !isConfigured(cfg);
  btn.textContent = state.busy ? 'Checking…' : 'Refresh';
  if (!isConfigured(cfg)) {
    $('#statusText').textContent = '';
    return;
  }
  const parts = [];
  if (state.last?.fetchedAt) parts.push(`Updated ${fmtClock(new Date(state.last.fetchedAt))}.`);
  parts.push(scheduleText());
  $('#statusText').textContent = parts.join(' ');
}

function renderBanners() {
  const box = $('#banners');
  box.replaceChildren();
  if (DEMO) {
    box.append(
      h('div', { class: 'banner' }, 'Demo mode: sample data, no Google requests, and the clock is pretending it’s 5:12 PM. ',
        h('a', { href: location.pathname }, 'Leave demo')),
    );
  }
  if (state.error) {
    const hint = hintFor(state.error);
    box.append(
      h('div', { class: 'banner error', role: 'alert' }, h('strong', {}, 'Traffic check failed. '), state.error, hint ? h('div', {}, hint) : null),
    );
  }
}

function renderHero() {
  const el = $('#hero');
  el.replaceChildren();
  const cfg = state.config;
  if (!isConfigured(cfg)) {
    el.append(
      h('div', { class: 'welcome' },
        h('h2', {}, 'Set up Traffic Check'),
        h('p', {}, 'Add your Google Maps API key, your office and home addresses, and two or three routes you like to drive. They’re saved only in this browser.'),
        h('div', { class: 'row' },
          h('button', { class: 'btn primary', type: 'button', onclick: openSettings }, 'Open settings'),
          DEMO ? null : h('a', { class: 'btn', href: '?demo' }, 'See a demo'))),
    );
    return;
  }

  const routes = currentRoutes();
  const rec = recommend(routes);
  if (!rec) {
    el.append(h('p', { class: 'eyebrow' }, state.busy ? 'Checking traffic…' : 'No traffic data yet'));
    if (!state.busy) el.append(h('p', { class: 'sub' }, 'Tap Refresh to check now.'));
    return;
  }

  const { pick, fastest, nextBest } = rec;
  const i = routeIndex(pick.id);
  const arrive = new Date(now().getTime() + pick.duration * 1000);
  let compare = null;
  if (nextBest && pick === fastest) {
    const diff = mins(nextBest.duration) - mins(pick.duration);
    compare = diff > 0
      ? h('p', { class: 'sub' }, h('strong', {}, `${diff} min faster`), ` than ${routeName(routeIndex(nextBest.id))}`)
      : h('p', { class: 'sub' }, `About the same as ${routeName(routeIndex(nextBest.id))}`);
  } else if (pick !== fastest) {
    const diff = mins(pick.duration) - mins(fastest.duration);
    compare = diff > 0
      ? h('p', { class: 'sub' }, `${routeName(routeIndex(fastest.id))} is ${diff} min faster, under your ${cfg.marginMin}-min switch threshold`)
      : h('p', { class: 'sub' }, `About the same as ${routeName(routeIndex(fastest.id))}`);
  }

  const ageMin = Math.floor((now().getTime() - state.last.fetchedAt) / 60_000);
  appendKids(el, [
    h('p', { class: 'eyebrow' }, 'Take'),
    h('div', { class: 'pick' }, badge(i), h('span', {}, routeName(i))),
    h('div', { class: 'big' }, String(mins(pick.duration)), h('small', {}, 'min')),
    h('p', { class: 'sub' }, 'Leave now, home around ', h('strong', {}, fmtClock(arrive))),
    compare,
    ageMin >= 15
      ? h('p', { class: 'stale' }, `⚠ These times are ${ageMin} min old. Tap Refresh for current traffic.`)
      : null,
  ]);
}

function trafficSummary(runs) {
  if (!runs?.length) return '';
  const total = (speed) => runs.filter((r) => r.speed === speed).reduce((a, r) => a + r.m, 0);
  const slow = total('SLOW');
  const jam = total('TRAFFIC_JAM');
  const unknown = total('UNKNOWN');
  const all = runs.reduce((a, r) => a + r.m, 0);
  if (unknown >= all * 0.95) return 'No traffic detail from Google';
  const parts = [];
  if (jam >= 100) parts.push(`${miles(jam)} mi jammed`);
  if (slow >= 100) parts.push(`${miles(slow)} mi slow`);
  return parts.length ? parts.join(', ') : 'Clear all the way';
}

function strip(runs) {
  if (!runs?.length) return h('span', { class: 'strip empty', 'aria-hidden': 'true' });
  return h('span', { class: 'strip', role: 'img', 'aria-label': trafficSummary(runs) },
    runs.map((r) =>
      h('span', {
        style: `flex:${r.m} 1 0px;background:var(${SPEED[r.speed].color})`,
        title: `${SPEED[r.speed].label}: ${miles(r.m)} mi`,
      })));
}

function renderRoutes() {
  const card = $('#routesCard');
  const cfg = state.config;
  card.hidden = !isConfigured(cfg);
  if (card.hidden) return;

  const routes = currentRoutes();
  const rec = recommend(routes);
  const sel = selectedId(rec);
  $('#routeList').replaceChildren(
    ...cfg.routes.map((rc, i) => {
      const r = routes[i];
      const delay = r.duration ? mins(r.duration - r.staticDuration) : null;
      const meta = [r.description ? `via ${r.description}` : null, r.distance ? `${miles(r.distance)} mi` : null]
        .filter(Boolean).join(' · ');
      return h('li', {},
        h('button', { class: 'route', type: 'button', 'aria-pressed': String(sel === rc.id), onclick: () => select(rc.id) },
          badge(i),
          h('span', { class: 'name' }, routeName(i), rec?.pick.id === rc.id ? h('span', { class: 'tag' }, 'Recommended') : null),
          h('span', { class: 'eta' }, r.duration ? `${mins(r.duration)} min` : '—'),
          h('span', { class: 'meta' }, meta || ' '),
          h('span', { class: 'delay' }, delay == null ? '' : delay >= 1 ? `+${delay} min from traffic` : 'No traffic delay'),
          strip(r.runs),
          h('span', { class: 'traffic-note' }, trafficSummary(r.runs)),
          r.error ? h('span', { class: 'route-error' }, `⚠ ${r.error}`) : null,
          (r.warnings || []).length ? h('span', { class: 'traffic-note' }, r.warnings.join(' · ')) : null));
    }),
  );

  const geoTimes = routes.map((r) => r.geometryAt).filter(Boolean);
  const geomAt = geoTimes.length ? Math.min(...geoTimes) : null;
  const note = $('#geomNote');
  note.textContent = geomAt && state.last && state.last.fetchedAt - geomAt > 60_000
    ? `Drive times are current. Colored bars and map lines are from ${fmtClock(new Date(geomAt))}; they refresh every 10 min to stay in Google’s free tier.`
    : '';
}

// ---------------------------------------------------------------- map

let gmap = null;
let mapsLoading = null;
let LabelOverlay = null;
let trafficLayer = null;
let overlays = [];
let fitted = false;
let mapError = null;
const pathCache = new Map();

function pathOf(r) {
  if (DEMO || !r?.poly) return null;
  let p = pathCache.get(r.poly);
  if (!p) {
    p = decodePolyline(r.poly);
    pathCache.set(r.poly, p);
  }
  return p;
}

function loadMaps(key) {
  if (mapsLoading || DEMO || !key) return mapsLoading;
  window.gm_authFailure = () => {
    mapError = 'Google Maps rejected the API key. Check that the Maps JavaScript API is turned on and the key allows this site.';
    gmap = null;
    showMapMessage(mapError);
  };
  mapsLoading = new Promise((resolve, reject) => {
    window.__trafficCheckMapsReady = resolve;
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__trafficCheckMapsReady`;
    script.async = true;
    script.onerror = () => reject(new Error('Could not load Google Maps.'));
    document.head.append(script);
  })
    .then(initMap)
    .catch((err) => {
      mapError = err.message;
      showMapMessage(mapError);
    });
  return mapsLoading;
}

function showMapMessage(text) {
  $('#map').replaceChildren(h('div', { class: 'map-empty' }, text));
}

async function initMap() {
  const maps = await google.maps.importLibrary('maps');
  await google.maps.importLibrary('core');

  LabelOverlay = class extends maps.OverlayView {
    constructor(lat, lng, el) {
      super();
      this.lat = lat;
      this.lng = lng;
      this.el = el;
    }
    onAdd() {
      this.getPanes().overlayMouseTarget.appendChild(this.el);
    }
    draw() {
      const p = this.getProjection()?.fromLatLngToDivPixel(new google.maps.LatLng(this.lat, this.lng));
      if (!p) return;
      this.el.style.left = `${p.x}px`;
      this.el.style.top = `${p.y}px`;
    }
    onRemove() {
      this.el.remove();
    }
  };

  const el = $('#map');
  el.replaceChildren();
  gmap = new maps.Map(el, {
    center: { lat: 39.5, lng: -98.35 },
    zoom: 4,
    disableDefaultUI: true,
    zoomControl: true,
    fullscreenControl: true,
    clickableIcons: false,
    colorScheme: 'FOLLOW_SYSTEM',
  });
  trafficLayer = new maps.TrafficLayer({ autoRefresh: true });
  if (state.showTraffic) trafficLayer.setMap(gmap);
  drawMap();
}

// Place a route's letter where that route is farthest from the others, so A/B/C
// labels sit on the stretch that makes each route different.
function labelPoint(path, others) {
  const sample = (p, k) => p.filter((_, j) => j % Math.max(1, Math.floor(p.length / k)) === 0);
  const lo = Math.floor(path.length * 0.15);
  const hi = Math.ceil(path.length * 0.85);
  const candidates = sample(path.slice(lo, hi), 80);
  if (!others.length || !candidates.length) return path[Math.floor(path.length / 2)];
  const otherPts = others.flatMap((o) => sample(o, 200));
  const cos = Math.cos((path[0][0] * Math.PI) / 180);
  let best = candidates[0];
  let bestD = -1;
  for (const c of candidates) {
    let dmin = Infinity;
    for (const o of otherPts) {
      const d = (c[0] - o[0]) ** 2 + ((c[1] - o[1]) * cos) ** 2;
      if (d < dmin) dmin = d;
    }
    if (dmin > bestD) {
      bestD = dmin;
      best = c;
    }
  }
  return best;
}

function drawMap() {
  if (!gmap || !state.config) return;
  overlays.forEach((o) => o.setMap(null));
  overlays = [];

  const routes = currentRoutes();
  const sel = selectedId(recommend(routes));
  const paths = routes.map(pathOf);
  const bounds = new google.maps.LatLngBounds();
  const toLL = (p) => p.map(([lat, lng]) => ({ lat, lng }));
  const add = (o) => (overlays.push(o), o);

  routes.forEach((r, i) => {
    const path = paths[i];
    if (!path?.length) return;
    path.forEach(([lat, lng]) => bounds.extend({ lat, lng }));
    if (r.id === sel) return;
    const line = add(new google.maps.Polyline({
      map: gmap, path: toLL(path), strokeColor: cssVar('--route-alt'), strokeOpacity: 0.85, strokeWeight: 5, zIndex: 1,
    }));
    line.addListener('click', () => select(r.id));
  });

  const si = routes.findIndex((r) => r.id === sel);
  const selPath = paths[si];
  if (selPath?.length) {
    add(new google.maps.Polyline({ map: gmap, path: toLL(selPath), strokeColor: cssVar('--casing'), strokeWeight: 10, zIndex: 2 }));
    const runs = routes[si].runs?.length ? routes[si].runs : [{ start: 0, end: selPath.length - 1, speed: 'UNKNOWN' }];
    for (const run of runs) {
      add(new google.maps.Polyline({
        map: gmap,
        path: toLL(selPath.slice(run.start, run.end + 1)),
        strokeColor: cssVar(SPEED[run.speed].color),
        strokeWeight: 6,
        zIndex: 3,
      }));
    }
  }

  routes.forEach((r, i) => {
    const path = paths[i];
    if (!path?.length) return;
    const [lat, lng] = labelPoint(path, paths.filter((p, j) => j !== i && p?.length));
    const el = h('button', { class: 'map-label', type: 'button', style: `background:${seriesVar(i)}`, title: routeName(i), 'aria-label': `Select ${routeName(i)}` }, LETTERS[i]);
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      select(r.id);
    });
    add(new LabelOverlay(lat, lng, el)).setMap(gmap);
  });

  const any = paths.find((p) => p?.length);
  if (any) {
    add(new LabelOverlay(any[0][0], any[0][1], h('div', { class: 'map-pin' }, 'Office'))).setMap(gmap);
    const endPt = any[any.length - 1];
    add(new LabelOverlay(endPt[0], endPt[1], h('div', { class: 'map-pin' }, 'Home'))).setMap(gmap);
    if (!fitted) {
      gmap.fitBounds(bounds, 48);
      fitted = true;
    }
  }
}

function mapsLink(rc) {
  const u = new URL('https://www.google.com/maps/dir/');
  u.searchParams.set('api', '1');
  u.searchParams.set('origin', state.config.office);
  u.searchParams.set('destination', state.config.home);
  u.searchParams.set('travelmode', 'driving');
  if (rc.via.length) u.searchParams.set('waypoints', rc.via.join('|'));
  return u.toString();
}

function renderMapPanel() {
  const card = $('#mapCard');
  const cfg = state.config;
  card.hidden = !isConfigured(cfg);
  if (card.hidden) return;

  if (DEMO) showMapMessage('The map shows up here once you add your own API key. (The demo makes no Google requests.)');
  else if (mapError) showMapMessage(mapError);

  const routes = currentRoutes();
  const sel = selectedId(recommend(routes));
  const i = routeIndex(sel);
  const rc = cfg.routes[i];
  const r = routes[i];
  $('#mapTools').replaceChildren(
    rc ? h('div', { class: 'sel' }, badge(i), h('span', {}, h('strong', {}, routeName(i)), r?.description ? ` · via ${r.description}` : '', DEMO ? '' : ' · tap another route or letter to compare')) : null,
    h('div', { class: 'map-actions' },
      rc ? h('a', { class: 'btn', href: mapsLink(rc), target: '_blank', rel: 'noopener' }, `Drive ${routeName(i)} in Google Maps ↗`) : null,
      DEMO ? null : h('button', {
        class: 'btn', type: 'button', 'aria-pressed': String(state.showTraffic),
        onclick: () => {
          state.showTraffic = !state.showTraffic;
          trafficLayer?.setMap(state.showTraffic ? gmap : null);
          renderMapPanel();
        },
      }, state.showTraffic ? 'Hide traffic on all roads' : 'Show traffic on all roads')),
  );
  drawMap();
}

// ---------------------------------------------------------------- trend chart

function niceStep(range) {
  for (const step of [1, 2, 5, 10, 15, 20, 30, 60]) if (range / step <= 4) return step;
  return 60;
}

function renderTrend() {
  const card = $('#trendCard');
  const cfg = state.config;
  card.hidden = !isConfigured(cfg);
  if (card.hidden) return;

  const box = $('#chart');
  const pts = (state.history?.points || []).filter((p) => cfg.routes.some((r) => p.d[r.id] != null));
  $('#legend').replaceChildren(
    ...cfg.routes.map((r, i) => h('span', {}, h('i', { style: `background:${seriesVar(i)}` }), `${LETTERS[i]} · ${routeName(i)}`)),
  );
  renderTable(pts);
  if (pts.length < 2) {
    box.replaceChildren(h('p', { class: 'muted small' }, 'The trend line appears after a couple of checks today.'));
    return;
  }

  const W = Math.max(280, Math.round(box.clientWidth || 560));
  const H = 200;
  const M = { l: 30, r: 54, t: 10, b: 24 };
  const { start, end } = windowBounds(cfg, new Date(pts[0].t));
  const x0 = Math.min(start.getTime(), pts[0].t);
  const x1 = Math.max(end.getTime(), pts[pts.length - 1].t);
  const vals = pts.flatMap((p) => cfg.routes.map((r) => p.d[r.id]).filter((v) => v != null)).map((v) => v / 60);
  let y0 = Math.floor(Math.min(...vals));
  let y1 = Math.ceil(Math.max(...vals));
  const step = niceStep(Math.max(1, y1 - y0));
  y0 = Math.floor(y0 / step) * step;
  y1 = Math.max(y0 + step, Math.ceil(y1 / step) * step);
  const X = (t) => M.l + ((t - x0) / (x1 - x0)) * (W - M.l - M.r);
  const Y = (v) => M.t + (1 - (v - y0) / (y1 - y0)) * (H - M.t - M.b);

  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': 'Drive time per route over today’s checks. Readings are in the table below.' });

  for (let v = y0; v <= y1; v += step) {
    svg.append(
      s('line', { class: v === y0 ? 'baseline' : 'gridline', x1: M.l, x2: W - M.r, y1: Y(v), y2: Y(v) }),
      s('text', { class: 'axis-text', x: M.l - 6, y: Y(v) + 3.5, 'text-anchor': 'end' }, v),
    );
  }
  const tickMs = (W < 480 ? 30 : 15) * 60_000;
  for (let t = Math.ceil(x0 / tickMs) * tickMs; t <= x1; t += tickMs) {
    svg.append(s('text', { class: 'axis-text', x: X(t), y: H - 6, 'text-anchor': 'middle' }, shortClock(new Date(t))));
  }

  const ends = [];
  cfg.routes.forEach((r, i) => {
    let d = '';
    let pen = false;
    let lastPt = null;
    for (const p of pts) {
      const v = p.d[r.id];
      if (v == null) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(v / 60).toFixed(1)}`;
      pen = true;
      lastPt = { x: X(p.t), y: Y(v / 60), v };
    }
    if (!d) return;
    svg.append(s('path', { class: 'series-line', d, style: `stroke:${seriesVar(i)}` }));
    svg.append(s('circle', { class: 'dot', cx: lastPt.x, cy: lastPt.y, r: 4, style: `fill:${seriesVar(i)}` }));
    ends.push({ ...lastPt, i });
  });

  // Direct end labels only when they don't collide; otherwise legend + tooltip carry identity.
  const ys = ends.map((e) => e.y).sort((a, b) => a - b);
  const collide = ys.some((y, k) => k > 0 && y - ys[k - 1] < 13);
  if (!collide) {
    for (const e of ends) svg.append(s('text', { class: 'end-label', x: e.x + 8, y: e.y + 4 }, `${LETTERS[e.i]} ${mins(e.v)}`));
  }

  // Hover layer: crosshair + tooltip at the nearest reading.
  const hover = s('g', { style: 'display:none' });
  const cross = s('line', { class: 'crosshair', y1: M.t, y2: H - M.b });
  hover.append(cross);
  const hoverDots = cfg.routes.map((r, i) => s('circle', { class: 'dot', r: 4, style: `fill:${seriesVar(i)}` }));
  hover.append(...hoverDots);
  svg.append(hover);
  const hit = s('rect', { x: M.l, y: 0, width: W - M.l - M.r + 10, height: H - M.b, fill: 'transparent' });
  svg.append(hit);
  const tip = h('div', { class: 'tip', hidden: true });

  const showAt = (clientX) => {
    const rect = svg.getBoundingClientRect();
    const sx = ((clientX - rect.left) / rect.width) * W;
    let p = pts[0];
    for (const q of pts) if (Math.abs(X(q.t) - sx) < Math.abs(X(p.t) - sx)) p = q;
    const px = X(p.t);
    hover.style.display = '';
    cross.setAttribute('x1', px);
    cross.setAttribute('x2', px);
    cfg.routes.forEach((r, i) => {
      const v = p.d[r.id];
      hoverDots[i].style.display = v == null ? 'none' : '';
      if (v != null) {
        hoverDots[i].setAttribute('cx', px);
        hoverDots[i].setAttribute('cy', Y(v / 60));
      }
    });
    tip.replaceChildren(
      h('div', { class: 't' }, fmtClock(new Date(p.t))),
      ...cfg.routes.map((r, i) => h('div', { class: 'r' }, h('i', { style: `background:${seriesVar(i)}` }), `${LETTERS[i]} · ${routeName(i)}`, h('b', {}, p.d[r.id] != null ? `${mins(p.d[r.id])} min` : '—'))),
    );
    tip.hidden = false;
    const scale = rect.width / W;
    const left = px * scale + 12;
    tip.style.left = `${left + tip.offsetWidth > rect.width ? px * scale - tip.offsetWidth - 12 : left}px`;
  };
  const hide = () => {
    hover.style.display = 'none';
    tip.hidden = true;
  };
  hit.addEventListener('pointermove', (e) => showAt(e.clientX));
  hit.addEventListener('pointerdown', (e) => showAt(e.clientX));
  hit.addEventListener('pointerleave', hide);

  box.replaceChildren(svg, tip);
}

function renderTable(pts) {
  const cfg = state.config;
  $('#table').replaceChildren(
    pts.length
      ? h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Time'), cfg.routes.map((r, i) => h('th', {}, `${LETTERS[i]} · ${routeName(i)}`)))),
          h('tbody', {}, [...pts].reverse().map((p) =>
            h('tr', {}, h('td', {}, fmtClock(new Date(p.t))), cfg.routes.map((r) => h('td', {}, p.d[r.id] != null ? `${mins(p.d[r.id])} min` : '—'))))))
      : h('p', { class: 'muted small' }, 'No readings yet today.'),
  );
}

// ---------------------------------------------------------------- settings

let draft = null;

function openSettings() {
  draft = structuredClone(state.config || defaultConfig());
  $('#fKey').value = draft.apiKey;
  $('#fKey').classList.add('masked');
  $('#toggleKey').textContent = 'Show';
  $('#fKey').closest('fieldset').hidden = DEMO;
  $('#fOffice').value = draft.office;
  $('#fHome').value = draft.home;
  $('#fStart').value = draft.window.start;
  $('#fEnd').value = draft.window.end;
  $('#fInterval').value = draft.intervalMin;
  $('#fMargin').value = draft.marginMin;
  $('#fDays').replaceChildren(
    ...[1, 2, 3, 4, 5, 6, 0].map((n) =>
      h('label', {}, h('input', { type: 'checkbox', value: String(n), checked: draft.window.days.includes(n) }), DAY_NAMES[n])),
  );
  $('#copyLink').disabled = DEMO || !isConfigured(state.config);
  $('#settingsError').textContent = '';
  renderRouteEditors();
  renderUsage();
  $('#settings').showModal();
}

function renderRouteEditors() {
  const examples = ['Freeway', 'Highway', 'Back roads'];
  $('#routeEditors').replaceChildren(
    ...draft.routes.map((r, i) =>
      h('div', { class: 'route-editor' },
        h('div', { class: 're-head' },
          badge(i),
          h('input', {
            type: 'text', value: r.name, placeholder: `Name, e.g. ${examples[i]}`, 'aria-label': `Route ${LETTERS[i]} name`,
            oninput: (e) => (r.name = e.target.value),
          }),
          i > 0 ? h('button', {
            class: 'icon-btn', type: 'button', title: 'Move up', 'aria-label': `Move route ${LETTERS[i]} up`,
            onclick: () => {
              [draft.routes[i - 1], draft.routes[i]] = [draft.routes[i], draft.routes[i - 1]];
              renderRouteEditors();
            },
          }, '↑') : null,
          draft.routes.length > 1 ? h('button', {
            class: 'icon-btn', type: 'button', title: 'Remove', 'aria-label': `Remove route ${LETTERS[i]}`,
            onclick: () => {
              draft.routes.splice(i, 1);
              renderRouteEditors();
            },
          }, '✕') : null),
        h('textarea', {
          rows: 2, value: r.via.join('\n'), placeholder: 'Via points, one per line (optional)', 'aria-label': `Route ${LETTERS[i]} via points`,
          spellcheck: 'false', oninput: (e) => (r.via = e.target.value.split('\n')),
        }))),
  );
  $('#addRoute').hidden = draft.routes.length >= MAX_ROUTES;
}

function renderUsage() {
  const u = store.get('usage');
  const el = $('#usage');
  if (DEMO || !u || u.month !== monthKey(new Date())) {
    el.textContent = '';
    return;
  }
  el.textContent = `Google requests from this device this month: ${u.eta.toLocaleString()} drive-time checks (5,000 free) and ${u.traffic.toLocaleString()} traffic-line checks (1,000 free).`;
}

function saveSettings(e) {
  e.preventDefault();
  draft.apiKey = $('#fKey').value;
  draft.office = $('#fOffice').value;
  draft.home = $('#fHome').value;
  draft.window = {
    start: $('#fStart').value,
    end: $('#fEnd').value,
    days: [...$('#fDays').querySelectorAll('input:checked')].map((c) => Number(c.value)),
  };
  draft.intervalMin = $('#fInterval').value;
  draft.marginMin = $('#fMargin').value;
  const cfg = normalizeConfig(draft);

  const problem =
    (!DEMO && !cfg.apiKey && 'Add your Google Maps API key.') ||
    (!cfg.office && 'Add your office address.') ||
    (!cfg.home && 'Add your home address.') ||
    (!$('#fStart').value || !$('#fEnd').value ? 'Set a start and end time.' : '') ||
    (hm(cfg.window.end) <= hm(cfg.window.start) && 'The end time needs to be after the start time.') ||
    (!cfg.window.days.length && 'Pick at least one day.');
  if (problem) {
    $('#settingsError').textContent = problem;
    return;
  }

  const prev = state.config;
  store.set('config', cfg);
  $('#settings').close();

  if (!DEMO && prev?.apiKey && prev.apiKey !== cfg.apiKey && mapsLoading) {
    location.reload(); // Maps JS can't swap keys after loading
    return;
  }
  state.config = cfg;
  if (!prev || routeSig(prev) !== routeSig(cfg)) {
    state.last = null;
    store.del('last');
    state.history = loadHistory();
    state.selectedId = null;
    fitted = false;
  }
  state.error = null;
  loadMaps(cfg.apiKey);
  render();
  if (!state.last) refresh();
  else scheduleNext();
}

async function copySetupLink() {
  const link = `${location.origin}${location.pathname}#setup=${b64url.encode(JSON.stringify(state.config))}`;
  const btn = $('#copyLink');
  try {
    await navigator.clipboard.writeText(link);
    btn.textContent = 'Copied';
  } catch {
    window.prompt('Copy this link:', link);
  }
  setTimeout(() => (btn.textContent = 'Copy setup link'), 2000);
}

function importFromHash() {
  const m = location.hash.match(/^#setup=([A-Za-z0-9_-]+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  try {
    const cfg = normalizeConfig(JSON.parse(b64url.decode(m[1])));
    if (!isConfigured(cfg)) throw new Error('incomplete');
    store.set('config', cfg);
    store.del('last');
    store.del('history');
  } catch {
    state.error = 'That setup link looks broken. Copy it again from the device that has your settings.';
  }
}

// ---------------------------------------------------------------- demo data

const DEMO_ROUTES = [
  { name: 'Freeway', via: ['Interstate on-ramp at Exit 12'], desc: 'I-80 E', base: 22, amp: 14, peak: 17 * 60 + 15, miles: 18.4,
    ivs: [[0, 20, 'NORMAL'], [20, 34, 'SLOW'], [34, 58, 'TRAFFIC_JAM'], [58, 70, 'SLOW'], [70, 100, 'NORMAL']] },
  { name: 'Highway', via: ['Route 9 & Mill Rd'], desc: 'US-9 N', base: 26, amp: 7, peak: 17 * 60 + 40, miles: 16.9,
    ivs: [[0, 48, 'NORMAL'], [48, 57, 'SLOW'], [57, 100, 'NORMAL']] },
  { name: 'Back roads', via: ['Oak St & Park Ave'], desc: 'Oak St and Park Ave', base: 31, amp: 4, peak: 17 * 60 + 25, miles: 15.2,
    ivs: [[0, 12, 'SLOW'], [12, 82, 'NORMAL'], [82, 90, 'SLOW'], [90, 100, 'NORMAL']] },
];

function demoConfig() {
  const saved = store.get('config');
  if (saved) return normalizeConfig(saved);
  return normalizeConfig({
    office: '100 Main St, Springfield (demo)',
    home: '42 Elm Ave, Shelbyville (demo)',
    routes: DEMO_ROUTES.map((r, i) => ({ id: `demo${i}`, name: r.name, via: r.via })),
    window: { start: '16:30', end: '18:00', days: [0, 1, 2, 3, 4, 5, 6] },
  });
}

// Demo data follows the route (demo0/demo1/demo2), not its position, so reordering behaves like the real thing.
const demoIndex = (route, fallback) => {
  const m = /^demo(\d)$/.exec(route.id);
  return m ? Number(m[1]) : fallback;
};

function demoMinutes(i, t) {
  const r = DEMO_ROUTES[i % DEMO_ROUTES.length];
  const d = new Date(t);
  const m = d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
  return r.base + r.amp * Math.exp(-(((m - r.peak) / 28) ** 2)) + 0.6 * Math.sin(m / 4 + i);
}

async function demoFetch(i, full) {
  await new Promise((res) => setTimeout(res, 350));
  const r = DEMO_ROUTES[i % DEMO_ROUTES.length];
  const t = now().getTime();
  const out = { duration: Math.round(demoMinutes(i, t) * 60), staticDuration: r.base * 60, distance: Math.round(r.miles * 1609.344) };
  if (full) {
    const path = Array.from({ length: 101 }, (_, k) => [40 + (0.2 * k) / 100, -100 + (0.1 * k) / 100]);
    out.poly = `demo${i}`;
    out.runs = buildRuns(path, r.ivs.map(([a, b, speed]) => ({ startPolylinePointIndex: a, endPolylinePointIndex: b, speed })));
    out.description = r.desc;
    out.warnings = [];
  }
  return out;
}

function seedDemoHistory() {
  if (state.history.points.length) return;
  const cfg = state.config;
  const { start } = windowBounds(cfg);
  const until = now().getTime() - cfg.intervalMin * 60_000;
  for (let t = start.getTime(); t <= until; t += cfg.intervalMin * 60_000) {
    const d = {};
    cfg.routes.forEach((r, i) => (d[r.id] = Math.round(demoMinutes(demoIndex(r, i), t) * 60)));
    state.history.points.push({ t, d });
  }
  store.set('history', state.history);
}

// ---------------------------------------------------------------- boot

function onResume() {
  if (document.hidden || !isConfigured(state.config)) return;
  const lastT = state.lastAttemptAt ?? state.last?.fetchedAt ?? 0;
  if (now().getTime() - lastT >= state.config.intervalMin * 60_000) refresh();
  else {
    render();
    scheduleNext();
  }
}

function tick() {
  if (!isConfigured(state.config)) return;
  if (state.history.day !== dayKey(now())) {
    state.history = loadHistory();
    renderTrend();
  }
  // Laptops that slept past a scheduled check: catch up.
  if (state.nextAt && !state.busy && now().getTime() > state.nextAt + 15_000) refresh();
  renderHero();
  renderStatus();
}

function init() {
  importFromHash();
  state.config = DEMO ? demoConfig() : store.get('config') ? normalizeConfig(store.get('config')) : null;
  if (DEMO) {
    // The demo clock restarts at 5:12 PM on every load, so start its data fresh too.
    store.del('last');
    store.del('history');
  }
  state.last = store.get('last');
  if (state.last && (!state.config || state.last.sig !== routeSig(state.config))) state.last = null;
  state.history = loadHistory();
  if (DEMO && state.config) seedDemoHistory();

  $('#refreshBtn').addEventListener('click', () => refresh());
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#settingsForm').addEventListener('submit', saveSettings);
  $('#cancelSettings').addEventListener('click', () => $('#settings').close());
  $('#addRoute').addEventListener('click', () => {
    draft.routes.push({ id: uid(), name: '', via: [] });
    renderRouteEditors();
  });
  $('#toggleKey').addEventListener('click', () => {
    const masked = $('#fKey').classList.toggle('masked');
    $('#toggleKey').textContent = masked ? 'Show' : 'Hide';
  });
  $('#copyLink').addEventListener('click', copySetupLink);
  $('#clearData').addEventListener('click', () => {
    if (!window.confirm('Remove your API key, addresses, routes and today’s readings from this browser?')) return;
    store.clearAll();
    location.reload();
  });
  document.addEventListener('visibilitychange', onResume);
  window.addEventListener('pageshow', (e) => e.persisted && onResume());
  window.addEventListener('online', onResume);
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(renderTrend, 150);
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => drawMap());
  setInterval(tick, 20_000);

  render();
  if (!isConfigured(state.config)) return;
  loadMaps(state.config.apiKey);
  onResume();
}

init();
