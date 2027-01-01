'use strict';

// ---------- Basics ----------
const TYPES = {
  running:  { label: 'Running',  color: '#d1401f' },
  walking:  { label: 'Walking',  color: '#1769c2' },
  hiking:   { label: 'Hiking',   color: '#2e7d32' },
  cycling:  { label: 'Cycling',  color: '#8a35b0' },
  swimming: { label: 'Swimming', color: '#00838f' },
  other:    { label: 'Other',    color: '#5f5f5f' },
};
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const num = v => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

function toType(text) {
  const s = String(text || '').toLowerCase();
  if (/run/.test(s)) return 'running';
  if (/walk/.test(s)) return 'walking';
  if (/hik/.test(s)) return 'hiking';
  if (/cycl|bik|ride/.test(s)) return 'cycling';
  if (/swim/.test(s)) return 'swimming';
  return 'other';
}
const km = m => (m == null ? '–' : (m / 1000).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' km');
function time(s) {
  if (s == null) return '–';
  s = Math.round(s);
  const p = n => String(n).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}
// Tempo: minutes per km, except cycling (km/h) and swimming (per 100 m).
function tempo(type, m, s) {
  if (!m || !s) return '–';
  if (type === 'cycling') return (m / s * 3.6).toFixed(1) + ' km/h';
  const per = type === 'swimming' ? 100 : 1000;
  const t = Math.round(s / m * per);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')} /${per === 100 ? '100 m' : 'km'}`;
}
const yearOf = a => (a.start ? String(new Date(a.start).getFullYear()) : 'planned');
const dateText = a => (a.start ? new Date(a.start).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Planned route');

// People who took part. Names are matched without caring about capital letters.
const sameName = (a, b) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
function cleanPeople(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const n = String(raw).replace(/\s+/g, ' ').trim().slice(0, 40);
    if (n && !out.some(x => sameName(x, n))) out.push(n);
  }
  return out;
}
const names = list => new Intl.ListFormat('en').format(list);
const has = (a, person) => a.people.some(p => sameName(p, person));
const signature = a => names(a.people);

function metres(a, b) {
  const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const lengthOf = pts => pts.reduce((sum, p, i) => sum + (i ? metres(pts[i - 1], p) : 0), 0);

// Drop points that don't change the line by more than ~4 m, so years of data stay fast.
function simplify(pts) {
  if (pts.length < 3) return pts;
  const k = Math.cos(pts[0][0] * Math.PI / 180), xy = pts.map(p => [p[1] * k * 111320, p[0] * 111320]);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(), dx = xy[b][0] - xy[a][0], dy = xy[b][1] - xy[a][1], len = dx * dx + dy * dy;
    let far = 16, at = -1;
    for (let i = a + 1; i < b; i++) {
      const t = len ? Math.max(0, Math.min(1, ((xy[i][0] - xy[a][0]) * dx + (xy[i][1] - xy[a][1]) * dy) / len)) : 0;
      const d = (xy[i][0] - xy[a][0] - t * dx) ** 2 + (xy[i][1] - xy[a][1] - t * dy) ** 2;
      if (d > far) { far = d; at = i; }
    }
    if (at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]).map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]);
}

// ---------- Storage (this browser only) ----------
let activities = [];
const dbReady = new Promise((ok, fail) => {
  const r = indexedDB.open('route-map', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('activities', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => fail(r.error);
});
async function store(mode, work) {
  const tx = (await dbReady).transaction('activities', mode);
  const req = work(tx.objectStore('activities'));
  return new Promise((ok, fail) => { tx.oncomplete = () => ok(req && req.result); tx.onerror = tx.onabort = () => fail(tx.error); });
}
const saveAll = list => store('readwrite', s => { list.forEach(a => s.put(a)); });

// ---------- Reading files ----------
function makeActivity(o) {
  const pts = (o.points || []).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180 && (p[0] || p[1]));
  const start = o.start && !isNaN(new Date(o.start)) ? new Date(o.start).toISOString() : null;
  const type = TYPES[o.type] ? o.type : 'other';
  return {
    id: o.id || newId(), people: cleanPeople(o.people), name: String(o.name || TYPES[type].label).slice(0, 120), type, start,
    distance: num(o.distance) ?? lengthOf(pts), duration: num(o.duration), hr: num(o.hr), maxHr: num(o.maxHr),
    ascent: num(o.ascent), points: simplify(pts), source: o.source || 'import',
  };
}

async function readFit(bytes) {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const d = await new FitParser({ force: true, mode: 'list', speedUnit: 'm/s', lengthUnit: 'm' }).parseAsync(buf);
  // A full Garmin export also holds sleep, steps and settings files: skip those.
  if (d.file_ids?.length && !d.file_ids.some(f => f.type === 'activity')) return [];
  const records = d.records || [];
  return (d.sessions || []).filter(s => s.sport !== 'transition' && s.start_time).map(s => {
    const from = +new Date(s.start_time), to = from + ((s.total_elapsed_time || s.total_timer_time || 0) + 1) * 1000;
    const mine = d.sessions.length === 1 ? records : records.filter(r => +new Date(r.timestamp) >= from && +new Date(r.timestamp) <= to);
    const sport = String(s.sport ?? 'other'), type = toType(sport);
    const sub = s.sub_sport && !['generic', 'other'].includes(s.sub_sport) ? String(s.sub_sport) : '';
    const nice = (type === 'other' ? sub || sport : type).replace(/_/g, ' ');
    return makeActivity({
      name: nice[0].toUpperCase() + nice.slice(1), type, start: s.start_time,
      distance: s.total_distance ?? (mine.some(r => r.position_lat != null) ? null : 0),
      duration: s.total_timer_time ?? s.total_elapsed_time,
      hr: s.avg_heart_rate, maxHr: s.max_heart_rate, ascent: s.total_ascent,
      points: mine.filter(r => r.position_lat != null).map(r => [r.position_lat, r.position_long]),
    });
  });
}

const kids = (el, tag) => [...el.getElementsByTagNameNS('*', tag)];
const text = (el, tag) => kids(el, tag)[0]?.textContent.trim() || '';
function parseXml(str) {
  const doc = new DOMParser().parseFromString(str, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('not a valid file');
  return doc;
}
const average = list => (list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : null);
const highest = list => list.reduce((a, b) => Math.max(a, b), 0) || null;

function readGpx(str) {
  const doc = parseXml(str);
  return [...kids(doc, 'trk'), ...kids(doc, 'rte')].map(trk => {
    const segs = trk.localName === 'rte' ? [kids(trk, 'rtept')] : kids(trk, 'trkseg').map(s => kids(s, 'trkpt'));
    let distance = 0, moving = 0, hrs = [], points = [], start = null;
    for (const seg of segs) {
      let prev = null;
      for (const p of seg) {
        const ll = [parseFloat(p.getAttribute('lat')), parseFloat(p.getAttribute('lon'))];
        const t = Date.parse(text(p, 'time')), hr = num(text(p, 'hr'));
        if (hr) hrs.push(hr);
        if (t && !start) start = t;
        if (prev) {
          const d = metres(prev.ll, ll), dt = (t - prev.t) / 1000;
          distance += d;
          if (dt > 0 && d / dt > 0.15) moving += dt; // leave out standing still
        }
        prev = { ll, t }; points.push(ll);
      }
    }
    const direct = tag => [...trk.children].find(c => c.localName === tag)?.textContent.trim();
    return makeActivity({ name: direct('name'), type: toType(direct('type') || direct('name')), start, distance, duration: moving || null, hr: average(hrs), maxHr: highest(hrs), points });
  }).filter(a => a.points.length);
}

function readTcx(str) {
  return kids(parseXml(str), 'Activity').map(act => {
    let distance = 0, duration = 0;
    for (const lap of kids(act, 'Lap')) {
      const own = tag => num([...lap.children].find(c => c.localName === tag)?.textContent) || 0;
      distance += own('DistanceMeters'); duration += own('TotalTimeSeconds');
    }
    const tps = kids(act, 'Trackpoint');
    const hrs = tps.map(t => kids(t, 'HeartRateBpm')[0]).filter(Boolean).map(h => num(text(h, 'Value'))).filter(Boolean);
    return makeActivity({
      type: toType(act.getAttribute('Sport')), start: text(act, 'Id'), distance, duration, hr: average(hrs), maxHr: highest(hrs),
      points: tps.filter(t => kids(t, 'Position').length).map(t => [parseFloat(text(t, 'LatitudeDegrees')), parseFloat(text(t, 'LongitudeDegrees'))]),
    });
  });
}

const WANTED = /\.(fit|gpx|tcx|zip|gz)$/i;
async function readFile(name, bytes, out) {
  const ext = name.toLowerCase().split('.').pop();
  if (ext === 'zip') {
    const names = [];
    fflate.unzipSync(bytes, { filter: f => { if (WANTED.test(f.name) && !f.name.startsWith('__MACOSX')) names.push(f.name); return false; } });
    for (let i = 0; i < names.length; i += 40) { // small batches keep memory use low
      const batch = new Set(names.slice(i, i + 40));
      const files = fflate.unzipSync(bytes, { filter: f => batch.has(f.name) });
      for (const n of batch) await readSafely(n, files[n], out);
    }
    return;
  }
  if (ext === 'gz') return readFile(name.slice(0, -3), fflate.gunzipSync(bytes), out);
  out.files++;
  if (out.files % 5 === 0) { say(`Reading file ${out.files}… ${out.found.length} activities found`); await new Promise(r => setTimeout(r)); }
  if (ext === 'fit') out.found.push(...await readFit(bytes));
  else if (ext === 'gpx') out.found.push(...readGpx(fflate.strFromU8(bytes)));
  else if (ext === 'tcx') out.found.push(...readTcx(fflate.strFromU8(bytes)));
  else if (ext === 'json') {
    const d = JSON.parse(fflate.strFromU8(bytes));
    if (d.app !== 'route-map' || !Array.isArray(d.activities)) throw new Error('not a backup from this app');
    out.found.push(...d.activities.map(makeActivity));
  } else throw new Error('this file type is not supported');
}
async function readSafely(name, bytes, out) {
  try { await readFile(name, bytes, out); }
  catch (e) { console.warn(name, e); out.failed.push(name.split('/').pop()); }
}

// The same activity can arrive twice (for example as FIT and GPX): compare start times.
function onlyNew(found, base) {
  // Two people may start together with their own watches, so different people never count as duplicates.
  const ids = new Set(base.map(a => a.id)), starts = new Map();
  const mark = a => {
    if (!a.start || a.source !== 'import') return;
    const t = Math.floor(Date.parse(a.start) / 30000);
    starts.set(t, [...(starts.get(t) || []), a]);
  };
  const samePeople = (a, b) => !a.people.length || !b.people.length || a.people.some(p => has(b, p));
  base.forEach(mark);
  return found.filter(a => {
    const t = a.start && a.source === 'import' ? Math.floor(Date.parse(a.start) / 30000) : null;
    if (ids.has(a.id) || (t != null && [t - 1, t, t + 1].some(x => (starts.get(x) || []).some(b => samePeople(a, b))))) return false;
    ids.add(a.id); mark(a); return true;
  });
}

// ---------- People ----------
let known = [], signAs = [];
try { known = cleanPeople(JSON.parse(localStorage.getItem('people'))); signAs = cleanPeople(JSON.parse(localStorage.getItem('signAs'))); } catch { /* start without names */ }
const allPeople = () => cleanPeople([...known, ...activities.flatMap(a => a.people)]);
function remember(key, list) { try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* names are then kept until the page closes */ } }

function peoplePicker(box, onChange = () => {}) {
  let chosen = [];
  const render = () => {
    const draftName = box.querySelector('input')?.value || '';
    box.innerHTML = cleanPeople([...allPeople(), ...chosen]).map(n => `<button type="button" data-name="${esc(n)}" aria-pressed="${chosen.some(c => sameName(c, n))}">${esc(n)}</button>`).join('')
      + '<span class="add"><input type="text" maxlength="40" placeholder="Add a name" aria-label="Add a name"><button type="button">Add</button></span>';
    box.querySelector('input').value = draftName;
  };
  const commit = () => {
    const input = box.querySelector('input'), [typed] = cleanPeople([input.value]);
    input.value = '';
    if (!typed) return;
    const name = allPeople().find(n => sameName(n, typed)) || typed;
    known = cleanPeople([...known, name]); remember('people', known);
    chosen = cleanPeople([...chosen, name]); render(); onChange(chosen);
  };
  box.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.name == null) { commit(); box.querySelector('input').focus(); return; }
    const n = b.dataset.name;
    chosen = chosen.some(c => sameName(c, n)) ? chosen.filter(c => !sameName(c, n)) : [...chosen, n];
    render(); onChange(chosen);
    [...box.querySelectorAll('[data-name]')].find(x => x.dataset.name === n)?.focus();
  });
  box.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); commit(); box.querySelector('input').focus(); } });
  return { set(list) { chosen = [...list]; const i = box.querySelector('input'); if (i) i.value = ''; render(); }, value() { commit(); return chosen; }, render };
}
const signText = () => { $('sign-text').textContent = signAs.length ? `New activities are signed: ${names(signAs)}` : 'Who are you adding activities for?'; };
const signer = peoplePicker($('sign-people'), list => { signAs = [...list]; remember('signAs', signAs); signText(); renderList(); });
const formPeople = peoplePicker($('form-people'));

// ---------- Published activities (shared.json next to the app) ----------
let published = [];
const own = () => activities.filter(a => !a.shared);
async function loadPublished() {
  if (location.protocol === 'file:') return;
  try {
    const r = await fetch('shared.json', { cache: 'no-cache' });
    if (!r.ok) return;
    const d = await r.json();
    if (d.app === 'route-map' && Array.isArray(d.activities)) published = d.activities.map(a => ({ ...makeActivity(a), shared: true }));
  } catch (e) { console.warn('shared.json', e); }
}
// Cut the line where it first gets r metres away from its first point.
function trimStart(pts, r) {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], n = Math.ceil(metres(a, b) / 20) || 1;
    for (let k = 1; k <= n; k++) {
      const q = [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n];
      if (metres(pts[0], q) >= r) return [q, ...pts.slice(k === n ? i + 1 : i)];
    }
  }
  return [];
}
function hideEnds(a) {
  // The cut differs per activity, but stays the same each time it is published.
  const r = 250 + [...a.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % 250;
  const cut = trimStart(trimStart(a.points, r).reverse(), r).reverse();
  return cut.length > 1 ? cut.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]) : [];
}
const pub = $('publish');
const toPublish = () => own().filter(a => a.source !== 'sample' && (pub.elements.person.value === 'all' || has(a, pub.elements.person.value.slice(2))));
function countPublish() { const n = toPublish().length, all = own().filter(a => a.source !== 'sample').length; $('pub-count').textContent = `${n} of ${all} activities will be in the file.`; }
function download(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
pub.onchange = countPublish;
$('btn-publish').onclick = () => {
  closePanels(); drawRoutes(); say('');
  const people = cleanPeople(own().filter(a => a.source !== 'sample').flatMap(a => a.people)), me = people.find(p => signAs.some(s => sameName(s, p)));
  pub.reset();
  pub.elements.person.innerHTML = '<option value="all">Everyone</option>' + people.map(p => `<option value="${esc('p:' + p)}"${p === me ? ' selected' : ''}>${esc(p)}</option>`).join('');
  countPublish(); show('publish');
};
$('pub-cancel').onclick = () => show('browse');
pub.onsubmit = e => {
  e.preventDefault();
  const list = toPublish(), { hide, hr } = pub.elements;
  if (!list.length) { say('There are no activities to publish.'); $('panel').scrollTop = 0; return; }
  download('shared.json', { app: 'route-map', activities: list.map(a => ({ ...a, points: hide.checked ? hideEnds(a) : a.points, hr: hr.checked ? a.hr : null, maxHr: hr.checked ? a.maxHr : null })) });
  show('browse');
  say('Saved shared.json to your downloads. Upload it to your GitHub repository. The name must be exactly shared.json, so rename it if your phone called it something like "shared (1).json".');
};

let importing = false;
async function importFiles(files) {
  if (importing || !files.length) return;
  importing = true; $('btn-import').disabled = true; say('Reading your files…');
  const out = { found: [], failed: [], files: 0 };
  try {
    for (const f of files) {
      try { await readSafely(f.name, new Uint8Array(await f.arrayBuffer()), out); }
      catch { out.failed.push(f.name); }
    }
    // Names already saved in a backup stay; everything else gets the chosen names.
    for (const a of out.found) if (!a.people.length) a.people = [...signer.value()];
    const fresh = onlyNew(out.found, own()), dup = out.found.length - fresh.length;
    await saveAll(fresh);
    activities.push(...fresh);
    let msg = fresh.length ? `Added ${fresh.length} ${fresh.length === 1 ? 'activity' : 'activities'}.` : 'No new activities found.';
    if (dup) msg += ` Skipped ${dup} you already had.`;
    if (out.failed.length) msg += ` Could not read ${out.failed.length}: ${out.failed.slice(0, 3).join(', ')}${out.failed.length > 3 ? '…' : ''}`;
    say(msg); closePanels(); refresh(true);
  } catch (e) { console.error(e); say('Could not save your activities. This browser may be out of storage space.'); }
  importing = false; $('btn-import').disabled = false;
}
function say(msg) { $('status').hidden = !msg; $('status').textContent = msg || ''; }

// ---------- Map ----------
const map = L.map('map', { preferCanvas: true, minZoom: 2, worldCopyJump: true }).setView([30, 10], 2);
map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
L.control.scale({ imperial: false }).addTo(map);
map.createPane('world').style.zIndex = 100; // simple outline, visible when street maps can't load
L.geoJSON(WORLD, { pane: 'world', renderer: L.canvas({ pane: 'world' }), interactive: false, style: { color: '#b4c0bd', weight: 1, fillColor: '#f6f5ef', fillOpacity: 1 } }).addTo(map);
function mapNote(msg) { $('mapnote').textContent = msg; $('mapnote').hidden = !msg; }
if (location.protocol === 'file:') {
  mapNote('Showing a simple outline map. Streets and paths appear once the app is online.');
} else {
  const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
  tiles.on('tileerror', () => mapNote('The detailed map could not load. Check your internet connection.'));
  tiles.on('tileload', () => mapNote(''));
}
const routes = L.layerGroup().addTo(map), draft = L.layerGroup().addTo(map);
let selected = null;

function drawRoutes() {
  routes.clearLayers();
  const list = shown().filter(a => a.points.length), far = map.getZoom() < 10;
  if (selected && !list.includes(selected) && selected.points.length) list.push(selected);
  list.sort((a, b) => (a === selected) - (b === selected));
  for (const a of list) {
    const color = TYPES[a.type].color, on = a === selected, dim = selected && !on;
    const add = layer => layer.bindTooltip(`${esc(a.name)}<br>${km(a.distance)}${a.people.length ? '<br>' + esc(signature(a)) : ''}`, { sticky: true }).on('click', () => { if (!drawing) openDetail(a); }).addTo(routes);
    if (on) L.polyline(a.points, { color: '#fff', weight: 9, interactive: false }).addTo(routes);
    add(L.polyline(a.points, { color, weight: on ? 5 : 3, opacity: dim ? 0.35 : 0.85, dashArray: a.start ? null : '7 7' }));
    if (far || on) add(L.circleMarker(a.points[0], { radius: 6, color: '#fff', weight: 1.5, fillColor: color, fillOpacity: dim ? 0.4 : 1 }));
  }
}
let wasFar = true;
map.on('zoomend', () => { const far = map.getZoom() < 10; if (far !== wasFar) { wasFar = far; drawRoutes(); } });
function fit(list) {
  const b = L.latLngBounds(list.flatMap(a => a.points));
  if (b.isValid()) map.fitBounds(b, { padding: [40, 40], maxZoom: 16 });
}

// ---------- List and statistics ----------
const filter = { type: 'all', year: 'all', person: 'all' }; // person: all, none, or p:Name
const byPerson = a => filter.person === 'all' || (filter.person === 'none' ? !a.people.length : has(a, filter.person.slice(2)));
const shown = () => activities.filter(a => (filter.type === 'all' || a.type === filter.type) && (filter.year === 'all' || yearOf(a) === filter.year) && byPerson(a));
const sum = (list, key) => list.reduce((t, a) => t + (a[key] || 0), 0);
let limit = 200;

function refresh(refit) {
  // Your own copy of an activity wins over the published one.
  const mine = own();
  activities = [...mine, ...onlyNew(published, mine)];
  activities.sort((a, b) => (b.start || '9').localeCompare(a.start || '9'));
  const years = [...new Set(activities.map(yearOf))].sort().reverse(), types = Object.keys(TYPES).filter(t => activities.some(a => a.type === t));
  if (!years.includes(filter.year)) filter.year = 'all';
  if (!types.includes(filter.type)) filter.type = 'all';
  const people = cleanPeople(activities.flatMap(a => a.people)).sort((a, b) => a.localeCompare(b)).map(n => 'p:' + n);
  if (people.length && activities.some(a => !a.people.length)) people.push('none');
  if (!people.includes(filter.person)) filter.person = 'all';
  const opts = (list, label, cur) => list.map(v => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label(v))}</option>`).join('');
  $('f-type').innerHTML = opts(['all', ...types], v => (v === 'all' ? 'All' : TYPES[v].label), filter.type);
  $('f-year').innerHTML = opts(['all', ...years], v => ({ all: 'All years', planned: 'Planned' }[v] || v), filter.year);
  $('f-person').innerHTML = opts(['all', ...people], v => ({ all: 'Everyone', none: 'Not signed' }[v] || v.slice(2)), filter.person);
  signer.render(); renderList(); renderStats(); drawRoutes();
  if (refit) fit(shown());
}

function renderList() {
  if (!activities.length) {
    $('list').innerHTML = `<div class="empty"><h2>Bring in your Garmin activities</h2>
      <ol><li>Sign in at <strong>Garmin Connect</strong> in a web browser.</li>
      <li>For one activity, open it, then choose <strong>Export File</strong> or <strong>Export to GPX</strong> in the gear menu.</li>
      <li>For your whole history, open your Garmin account page and request a copy of your data. Garmin emails you a download link.</li>
      <li>Choose <strong>Import files</strong> here and pick what you downloaded. Zip files work as they are.</li></ol>
      <button id="btn-sample">Try it with sample data</button></div>`;
    $('btn-sample').onclick = addSample;
    return;
  }
  const list = shown(), unsigned = list.filter(a => !a.people.length && !a.shared);
  $('list').innerHTML = (unsigned.length && signAs.length ? `<p>${unsigned.length} ${unsigned.length === 1 ? 'activity has' : 'activities have'} no name. <button id="btn-sign">Sign as ${esc(names(signAs))}</button></p>` : '') + (activities.some(a => a.source === 'sample') ? '<p>You are seeing made-up sample data. <button id="btn-unsample" class="link">Remove it</button></p>' : '')
    + list.slice(0, limit).map(a => `<button class="item" data-id="${esc(a.id)}"><span class="dot" style="background:${TYPES[a.type].color}"></span>
      <span class="name">${esc(a.name)}</span><span class="num">${km(a.distance)}</span>
      <span class="sub num">${dateText(a)}${a.duration ? ' · ' + time(a.duration) : ''}${a.points.length ? '' : ' · no map data'}${a.people.length ? '<br>' + esc(signature(a)) : ''}</span></button>`).join('')
    + (list.length > limit ? `<button id="btn-more">Show more (${list.length - limit} left)</button>` : '')
    + (list.length ? '' : '<p>No activities match these filters.</p>');
  if ($('btn-sign')) $('btn-sign').onclick = async () => {
    const signed = unsigned.map(a => ({ ...a, people: [...signAs] }));
    try { await saveAll(signed); } catch { say('Could not save the names.'); return; }
    unsigned.forEach((a, i) => { a.people = signed[i].people; }); refresh();
  };
  if ($('btn-more')) $('btn-more').onclick = () => { limit += 200; renderList(); };
  if ($('btn-unsample')) $('btn-unsample').onclick = async () => {
    const gone = activities.filter(a => a.source === 'sample');
    await store('readwrite', s => { gone.forEach(a => s.delete(a.id)); });
    activities = activities.filter(a => a.source !== 'sample'); say(''); refresh(true);
  };
}
$('list').onclick = e => { const b = e.target.closest('.item'); if (b) openDetail(activities.find(a => a.id === b.dataset.id), true); };

function renderStats() {
  const done = shown().filter(a => a.start), all = activities.filter(a => a.start && byPerson(a));
  if (!all.length) { $('stats').innerHTML = '<p>Totals appear here once there are completed activities.</p>'; return; }
  const types = Object.keys(TYPES).filter(t => done.some(a => a.type === t));
  const row = (name, list, type, cls = '') => `<tr class="${cls}"><th scope="row">${name}</th><td>${list.length}</td><td>${km(sum(list, 'distance'))}</td><td>${time(sum(list, 'duration'))}${type ? `<small>${avgTempo(type, list)}</small>` : ''}</td></tr>`;
  const years = [...new Set(all.map(yearOf))].sort().reverse();
  const cell = list => `<td>${list.length ? `${km(sum(list, 'distance'))}<small>${time(sum(list, 'duration'))}</small>` : '–'}</td>`;
  const yearRow = (name, list, cls = '') => `<tr class="${cls}"><th scope="row">${name}</th>${cell(list.filter(a => a.type === 'running'))}${cell(list.filter(a => a.type === 'walking'))}${cell(list)}</tr>`;
  const when = filter.year === 'all' ? 'all years' : filter.year, who = filter.person.startsWith('p:') ? esc(filter.person.slice(2)) + ', ' : '';
  const people = cleanPeople(done.flatMap(a => a.people)).sort((a, b) => a.localeCompare(b));
  const personTable = filter.person === 'all' && people.length ? `<h3>Person by person, ${when}</h3>
    <table><thead><tr><th>Person</th><th>Running</th><th>Walking</th><th>All activities</th></tr></thead><tbody>
    ${people.map(p => yearRow(esc(p), done.filter(a => has(a, p)))).join('')}</tbody></table>
    <p><small>A trip together counts in full for each person, but only once in the totals.</small></p>` : '';
  $('stats').innerHTML = `<h3>Totals, ${who}${when}</h3>
    ${done.length ? `<table><thead><tr><th>Activity</th><th>Count</th><th>Distance</th><th>Time and tempo</th></tr></thead><tbody>
    ${types.map(t => row(TYPES[t].label, done.filter(a => a.type === t), t)).join('')}${types.length > 1 ? row('Total', done, null, 'total') : ''}</tbody></table>` : '<p>No completed activities match these filters.</p>'}
    ${personTable}
    <h3>Year by year${who ? ', ' + who.slice(0, -2) : ''}</h3>
    <table><thead><tr><th>Year</th><th>Running</th><th>Walking</th><th>All activities</th></tr></thead><tbody>
    ${years.map(y => yearRow(y, all.filter(a => yearOf(a) === y))).join('')}${years.length > 1 ? yearRow('Total', all, 'total') : ''}</tbody></table>
    <p><small>Hiking is counted separately from walking, as in Garmin. The year-by-year table always covers every year and activity type.</small></p>`;
}
function avgTempo(type, list) {
  const both = list.filter(a => a.distance && a.duration);
  return type === 'other' ? '' : tempo(type, sum(both, 'distance'), sum(both, 'duration'));
}

// ---------- Details ----------
function show(view) { for (const v of ['browse', 'detail', 'form', 'publish']) $(v).hidden = v !== view; $('panel').scrollTop = 0; }
function closePanels() { selected = null; stopDrawing(); show('browse'); }
function openDetail(a, zoom) {
  selected = a; show('detail');
  const facts = [['Distance', km(a.distance)], ['Time', time(a.duration)], [a.type === 'cycling' ? 'Speed' : 'Tempo', tempo(a.type, a.distance, a.duration)],
    ['Avg heart rate', a.hr ? Math.round(a.hr) + ' bpm' : '–'], ['Max heart rate', a.maxHr ? Math.round(a.maxHr) + ' bpm' : '–'], ['Climb', a.ascent != null ? Math.round(a.ascent) + ' m' : '–']];
  $('detail').innerHTML = `<button id="d-back">Back to all</button>
    <h2 style="margin-top:16px">${esc(a.name)}</h2>
    <div><span class="dot" style="background:${TYPES[a.type].color}"></span> ${TYPES[a.type].label} · ${dateText(a)}</div>
    ${a.people.length ? `<div><strong>${esc(signature(a))}</strong></div>` : ''}
    <dl>${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    ${a.points.length ? '' : '<p>This activity has no GPS data, so it is not on the map.</p>'}
    ${a.shared ? '<p>This is a published activity, so it can only be viewed here.</p>' : '<div class="row"><button id="d-edit">Edit</button><button id="d-delete">Delete</button></div>'}`;
  $('d-back').onclick = () => { closePanels(); drawRoutes(); };
  if (!a.shared) $('d-edit').onclick = () => openForm(a);
  if (!a.shared) $('d-delete').onclick = async () => {
    if (!confirm(`Delete "${a.name}"?`)) return;
    await store('readwrite', s => s.delete(a.id));
    activities = activities.filter(x => x !== a); closePanels(); refresh();
  };
  drawRoutes(); if (zoom) fit([a]);
}

// ---------- Draw a route / edit ----------
let drawing = false, pts = [], editing = null;
const form = $('form');
form.elements.type.innerHTML = Object.entries(TYPES).map(([v, t]) => `<option value="${v}">${t.label}</option>`).join('');
function openForm(a) {
  editing = a || null; form.reset(); show('form');
  $('form-title').textContent = a ? 'Edit activity' : 'Draw a route';
  $('draw-help').hidden = !!a;
  formPeople.set(a ? a.people : signAs);
  if (a) {
    const f = form.elements, d = a.start && new Date(a.start);
    f.name.value = a.name; f.type.value = a.type; f.hr.value = a.hr ? Math.round(a.hr) : ''; f.duration.value = a.duration ? time(a.duration) : '';
    f.date.value = d ? new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
    f.date.dataset.was = f.date.value;
  } else { selected = null; drawing = true; pts = []; $('map').classList.add('drawing'); drawDraft(); drawRoutes(); }
}
function stopDrawing() { drawing = false; pts = []; draft.clearLayers(); $('map').classList.remove('drawing'); }
function drawDraft() {
  draft.clearLayers();
  L.polyline(pts, { color: '#111', weight: 4, interactive: false }).addTo(draft);
  pts.forEach(p => L.circleMarker(p, { radius: 5, color: '#111', fillColor: '#fff', fillOpacity: 1, weight: 2, interactive: false }).addTo(draft));
  $('draw-dist').textContent = km(lengthOf(pts));
}
map.on('click', e => { if (drawing) { const p = e.latlng.wrap(); pts.push([p.lat, p.lng]); drawDraft(); } });
$('btn-undo').onclick = () => { pts.pop(); drawDraft(); };
$('btn-cancel').onclick = () => { const a = editing; if (a) openDetail(a); else { closePanels(); drawRoutes(); } };
form.onsubmit = async e => {
  e.preventDefault();
  if (!editing && pts.length < 2) { say('Click at least two points on the map first.'); $('panel').scrollTop = 0; return; }
  const f = form.elements, parts = f.duration.value ? f.duration.value.split(':').map(Number) : null;
  const secs = parts ? parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0) : null;
  const data = { name: f.name.value.trim() || TYPES[f.type.value].label, type: f.type.value, duration: secs || null, hr: num(f.hr.value), people: [...formPeople.value()] };
  // Keep the exact original start time (with seconds) unless the date was changed.
  if (!editing || f.date.value !== f.date.dataset.was) data.start = f.date.value ? new Date(f.date.value).toISOString() : null;
  if (editing && editing.hr && data.hr === Math.round(editing.hr)) data.hr = editing.hr;
  const a = editing ? { ...editing, ...data } : { ...makeActivity({ ...data, points: pts, source: 'manual' }), points: pts.slice() };
  try { await saveAll([a]); } catch { say('Could not save. This browser may be out of storage space.'); return; }
  activities = activities.filter(x => x !== editing); activities.push(a);
  say(''); stopDrawing(); selected = a; refresh(); openDetail(a);
};

// ---------- Sample data ----------
async function addSample() {
  const y = new Date().getFullYear();
  const loop = (lat, lon, r, wob) => Array.from({ length: 121 }, (_, i) => { const t = i / 60 * Math.PI, k = r * (1 + wob * Math.sin(3 * t) + wob / 2 * Math.cos(7 * t)); return [lat + k * Math.sin(t), lon + k * Math.cos(t) / Math.cos(lat * Math.PI / 180)]; });
  const list = [
    ['Central Park run', 'running', [y - 1, 9, 12, 8], [40.7825, -73.9655, 0.011, .2], 340, 152],
    ['Tiergarten run', 'running', [y - 1, 5, 3, 18], [52.5145, 13.35, 0.009, .25], 325, 158],
    ['Hyde Park run', 'running', [y - 2, 8, 20, 9], [51.5073, -0.1657, 0.007, .2], 355, 149],
    ['Evening walk in Rome', 'walking', [y - 1, 4, 18, 19], [41.895, 12.483, 0.008, .3], 690, 102],
    ['Sydney walk', 'walking', [y - 2, 1, 9, 10], [-33.864, 151.216, 0.006, .2], 720, 98],
    ['Ride around Zürich', 'cycling', [y - 2, 6, 15, 11], [47.39, 8.56, 0.05, .2], 150, 131],
  ].map(([name, type, d, l, pace, hr], i) => { const points = loop(...l), distance = lengthOf(points);
    return makeActivity({ name, type, start: new Date(...d), points, distance, duration: distance / 1000 * pace, hr, maxHr: hr + 21, people: [['Anna'], ['Ben'], ['Anna', 'Ben']][i % 3], source: 'sample' }); });
  await saveAll(list); activities.push(...list); refresh(true);
}

// ---------- Buttons ----------
$('btn-import').onclick = () => $('file').click();
$('file').onchange = async e => { const files = [...e.target.files]; e.target.value = ''; await importFiles(files); };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); importFiles([...e.dataTransfer.files]); });
$('btn-draw').onclick = () => { say(''); stopDrawing(); openForm(); };
$('f-type').onchange = e => { filter.type = e.target.value; limit = 200; refresh(true); };
$('f-person').onchange = e => { filter.person = e.target.value; limit = 200; refresh(true); };
$('f-year').onchange = e => { filter.year = e.target.value; limit = 200; refresh(true); };
for (const t of ['list', 'stats']) $('tab-' + t).onclick = () => { for (const o of ['list', 'stats']) { $(o).hidden = o !== t; $('tab-' + o).setAttribute('aria-pressed', o === t); } };
$('btn-backup').onclick = () => {
  download(`fitness-tracker-backup-${new Date().toISOString().slice(0, 10)}.json`, { app: 'route-map', activities: own() });
  say('Backup saved to your downloads. Use Import files to load it again, here or on another device.');
};
$('btn-clear').onclick = async () => {
  if (!own().length || !confirm('Delete all activities from this browser? You can only get them back from a backup or by importing again.')) return;
  await store('readwrite', s => s.clear()); activities = []; say(''); closePanels(); refresh(); map.setView([30, 10], 2);
};

signer.set(signAs); signText(); $('signing').open = !signAs.length;
refresh();
store('readonly', s => s.getAll()).then(list => { activities = [...activities.filter(a => a.shared), ...list].map(a => ({ ...a, people: cleanPeople(a.people) })); refresh(true); navigator.storage?.persist?.(); })
  .catch(() => say('This browser is not letting the app save data. Private browsing can cause this.'));
loadPublished().then(() => { if (published.length) refresh(!selected && !drawing); });
