'use strict';
{
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* ---------- saved settings ---------- */
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('fieldmap.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('fieldmap.' + k, JSON.stringify(v)); } catch {} }
};

/* ---------- on-phone database ---------- */
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const done = t => new Promise((ok, no) => { t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error || new Error('Storage failed')); });
let dbp;
function openDB() {
  return dbp ||= new Promise((ok, no) => {
    const r = indexedDB.open('fieldmap', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('tiles'); r.result.createObjectStore('meta'); };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}
const tileKeys = id => IDBKeyRange.bound(id + '/', id + '/\uffff');

/* Copies a map file in. The old map stays in use until the new one is complete. */
async function importPack(file, progress) {
  const magic = new TextDecoder().decode(await file.slice(0, 8).arrayBuffer());
  if (magic !== 'FLDMAP1\n') throw new Error("That isn't a field map file. Choose the one ending in .bin.");
  const n = new DataView(await file.slice(8, 12).arrayBuffer()).getUint32(0, true);
  const text = await file.slice(12, 12 + n).text();
  const head = JSON.parse(text), base = 12 + n;
  const tiles = Object.entries(head.tiles).sort((a, b) => a[1][0] - b[1][0]);
  const last = tiles.at(-1)[1];
  if (file.size < base + last[0] + last[1]) throw new Error('The map file is incomplete. Copy it to this phone again.');
  const db = await openDB(), id = 'm' + Date.now();
  const old = await req(db.transaction('meta').objectStore('meta').get('current'));
  try {
    for (let i = 0; i < tiles.length; i += 300) {
      const part = tiles.slice(i, i + 300), a = part[0][1][0], z = part.at(-1)[1];
      const buf = await file.slice(base + a, base + z[0] + z[1]).arrayBuffer();
      const t = db.transaction('tiles', 'readwrite'), s = t.objectStore('tiles');
      for (const [k, [o, l]] of part) s.put(buf.slice(o - a, o - a + l), id + '/' + k);
      await done(t);
      progress(Math.min(1, (i + 300) / tiles.length));
    }
    delete head.tiles;
    const t = db.transaction('meta', 'readwrite');
    t.objectStore('meta').put({ id, head: JSON.stringify(head) }, 'current');
    await done(t);
  } catch (e) {
    try { db.transaction('tiles', 'readwrite').objectStore('tiles').delete(tileKeys(id)); } catch {}
    if (e && e.name === 'QuotaExceededError') throw new Error('This phone is out of space. Free up about 200 MB and try again.');
    throw e;
  }
  if (old) { const t = db.transaction('tiles', 'readwrite'); t.objectStore('tiles').delete(tileKeys(old.id)); await done(t); }
}

/* ---------- geometry ---------- */
const RAD = Math.PI / 180;
const mLat = lat => 111133 - 560 * Math.cos(2 * lat * RAD), mLon = lat => 111413 * Math.cos(lat * RAD) - 94 * Math.cos(3 * lat * RAD); // metres in a degree
function distBear(a, b) {
  const p = (a[1] + b[1]) / 2, x = (b[0] - a[0]) * mLon(p), y = (b[1] - a[1]) * mLat(p);
  return [Math.hypot(x, y), (Math.atan2(x, y) / RAD + 360) % 360];
}
const fmtD = m => m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km';
const compass = b => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(b / 45) % 8];
let areas = [];
function prepAreas(pack) {
  areas = [];
  for (const s of pack.keepout) for (const f of pack.sources[s].features) {
    const g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const rings of polys) {
      let b = [180, 90, -180, -90];
      for (const c of rings[0]) b = [Math.min(b[0], c[0]), Math.min(b[1], c[1]), Math.max(b[2], c[0]), Math.max(b[3], c[1])];
      areas.push({ b, rings, kind: f.properties.kind, title: f.properties.title });
    }
  }
}
/* What is at this spot, and how far is the nearest keep-out line (looked for up to 2 km away)? */
function ground(lon, lat) {
  const kx = mLon(lat), ky = mLat(lat), px = 2000 / kx, py = 2000 / ky, inside = [];
  let near = null;
  for (const a of areas) {
    if (lon < a.b[0] - px || lon > a.b[2] + px || lat < a.b[1] - py || lat > a.b[3] + py) continue;
    let hit = false, d2 = Infinity;
    for (const r of a.rings) for (let i = 1; i < r.length; i++) {
      const x1 = (r[i - 1][0] - lon) * kx, y1 = (r[i - 1][1] - lat) * ky, x2 = (r[i][0] - lon) * kx, y2 = (r[i][1] - lat) * ky;
      if ((y1 > 0) !== (y2 > 0) && x1 - y1 * (x2 - x1) / (y2 - y1) > 0) hit = !hit;
      const dx = x2 - x1, dy = y2 - y1, q = dx * dx + dy * dy, t = q ? Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / q)) : 0;
      const ex = x1 + t * dx, ey = y1 + t * dy; d2 = Math.min(d2, ex * ex + ey * ey);
    }
    if (hit) inside.push(a);
    else if (d2 < 4e6 && (!near || d2 < near.d2)) near = { d2, a };
  }
  return { inside, near: near && { d: Math.sqrt(near.d2), title: near.a.title, kind: near.a.kind } };
}

/* ---------- map ---------- */
let pack, map, me = null, follow = false, watch = null, heading = null, selected = null, marker, arrow;
const names = a => [...new Set(a.map(x => x.title))].slice(0, 3).join(', ');

async function start(cur) {
  pack = JSON.parse(cur.head);
  prepAreas(pack);
  const db = await openDB();
  maplibregl.addProtocol('tile', async p => {
    const data = await req(db.transaction('tiles').objectStore('tiles').get(cur.id + '/' + p.url.slice(7)));
    if (!data) throw new Error('no tile');
    return { data };
  });
  const sources = { sat: { type: 'raster', tiles: ['tile://{z}/{x}/{y}'], tileSize: 256, minzoom: pack.minzoom, maxzoom: pack.maxzoom, bounds: pack.bbox } };
  for (const [k, d] of Object.entries(pack.sources)) sources[k] = { type: 'geojson', data: d, tolerance: 0.2 };
  const empty = { type: 'FeatureCollection', features: [] };
  sources.me = { type: 'geojson', data: empty }; sources.go = { type: 'geojson', data: empty };
  const off = store.get('toggles', {});
  const on = t => off[t.name] ?? t.on;
  const layers = [{ id: 'bg', type: 'background', paint: { 'background-color': '#4a2c20' } }, ...pack.layers.map(l => ({ ...l }))];
  for (const t of pack.toggles) if (!on(t)) for (const l of layers) if (t.layers.includes(l.id)) l.layout = { ...l.layout, visibility: 'none' };
  const firstPt = layers.findIndex(l => l.source === 'pts');
  layers.splice(firstPt < 0 ? layers.length : firstPt, 0,
    { id: 'acc', type: 'fill', source: 'me', paint: { 'fill-color': '#3d8bff', 'fill-opacity': .22 } },
    { id: 'go', type: 'line', source: 'go', paint: { 'line-color': '#3d8bff', 'line-width': 4, 'line-dasharray': [1.5, 1] } });
  const [w, s, e, n] = pack.bbox, view = store.get('view');
  map = new maplibregl.Map({
    container: 'map', style: { version: 8, sources, layers }, attributionControl: false, minZoom: 6.5, maxZoom: 19, pitchWithRotate: false, touchPitch: false,
    maxBounds: [[w - 1.2, s - 1], [e + 1.2, n + 1]],
    ...(view ? { center: view.c, zoom: view.z } : { bounds: [[pack.view[0], pack.view[1]], [pack.view[2], pack.view[3]]], fitBoundsOptions: { padding: { top: 60, left: 30, right: 30, bottom: 130 } } })
  });
  window.fieldmap = map;
  map.addControl(new maplibregl.ScaleControl({ maxWidth: 110 }), 'top-left');
  map.on('moveend', () => store.set('view', { c: map.getCenter().toArray(), z: map.getZoom() }));
  map.on('dragstart', () => setFollow(false));
  map.on('rotate', () => { $('bnorth').hidden = Math.abs(map.getBearing()) < 1; $('bnorth').firstElementChild.style.transform = `rotate(${-map.getBearing()}deg)`; drawArrow(); });
  map.on('click', tap);
  buildLayers(on);
  $('setup').hidden = true; $('ui').hidden = false;
  if (store.get('gps', false)) startGPS();
}

/* ---------- layer switches ---------- */
function buildLayers(on) {
  const body = $('lbody'); body.textContent = '';
  const groups = [...new Set(pack.toggles.map(t => t.group))], saved = () => store.get('toggles', {});
  const set = (t, v) => { store.set('toggles', { ...saved(), [t.name]: v }); for (const l of t.layers) map.setLayoutProperty(l, 'visibility', v ? 'visible' : 'none'); };
  for (const g of groups) {
    const ts = pack.toggles.filter(t => t.group === g), boxes = [];
    const h = el('div', 'grp'), all = el('button'); h.append(el('h3', '', g), all); body.append(h);
    const label = () => { all.textContent = boxes.some(b => b.checked) ? 'Turn all off' : 'Turn all on'; };
    if (g === 'Points') {
      const k = el('p', 'key');
      for (const [c, t] of [['#ffd60a', 'high'], ['#ff9500', 'medium'], ['#fff', 'low confidence']]) { const b = el('b'); b.style.background = c; k.append(b, t); }
      body.append(k);
    }
    for (const t of ts) {
      const r = el('label', 'row'), sw = el('span', 'sw'), [kind, val] = Object.entries(t.swatch)[0], i = el('input');
      if (kind === 'text') sw.textContent = val; else { const s = el('i', kind); if (kind === 'box') { s.style.borderColor = val; s.style.background = val + '55'; } else s.style.background = val; sw.append(s); }
      i.type = 'checkbox'; i.checked = on(t); i.addEventListener('change', () => { set(t, i.checked); label(); });
      boxes.push(i); r.append(sw, el('span', 'n', t.name), i); body.append(r);
    }
    all.addEventListener('click', () => { const v = !boxes.some(b => b.checked); boxes.forEach((b, i) => { b.checked = v; set(ts[i], v); }); label(); });
    label();
  }
  const f = el('div', 'foot'), ready = el('p');
  f.append(el('p', '', 'Map: ' + pack.title), ready);
  const swReady = 'serviceWorker' in navigator ? Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(r, 20000))]) : Promise.resolve();
  ready.textContent = 'Checking that everything is saved on this phone…';
  swReady.then(r => { ready.textContent = r ? 'Everything is saved on this phone and works offline.' : 'The app itself is not saved for offline use yet. Open it once with signal and check here again.'; });
  for (const c of pack.credits) f.append(el('p', '', c));
  const b = el('button', 'plain', 'Load a newer map file'); b.addEventListener('click', () => { closeSheets(); showSetup(true); }); f.append(b); body.append(f);
}

/* ---------- details ---------- */
function closeSheets() { $('sheet').hidden = $('layers').hidden = true; selected = null; drawGo(); }
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', closeSheets);
$('blayers').addEventListener('click', () => { closeSheets(); $('layers').hidden = false; });
const parse = s => { try { return JSON.parse(s); } catch { return []; } };
function tap(e) {
  const { x, y } = e.point, seen = new Set(), found = [];
  const vis = pack.layers.filter(l => pack.taps.includes(l.source) && l.type !== 'symbol' && map.getLayoutProperty(l.id, 'visibility') !== 'none');
  for (const s of pack.taps) {
    const ids = vis.filter(l => l.source === s).map(l => l.id); if (!ids.length) continue;
    const small = s === 'pts' || s === 'ended' || s === 'trk';
    let fs = map.queryRenderedFeatures(small ? [[x - 16, y - 16], [x + 16, y + 16]] : [x, y], { layers: ids });
    if (s === 'pts' || s === 'ended') fs = fs.sort((a, b) => far(a, x, y) - far(b, x, y)).slice(0, 1);
    for (const f of fs) { const k = s + f.properties.title; if (!seen.has(k)) { seen.add(k); found.push({ s, f }); } }
  }
  closeSheets(); if (!found.length) return;
  const body = $('sbody'); body.textContent = '';
  for (const { s, f } of found.slice(0, 8)) {
    const p = f.properties, d = el('div', 'item');
    d.append(el('h2', '', (s === 'live' ? 'Live tenement ' : s === 'pend' ? 'Application ' : s === 'her' ? 'Heritage place ' : s === 'ended' ? 'Ended ' : '') + p.title));
    if (f.geometry.type === 'Point' && !selected) { selected = f.geometry.coordinates; const n = el('span', 'nav'); n.id = 'nav'; d.append(n); }
    for (const t of parse(p.text || '[]')) d.append(el('p', '', t));
    const dl = el('dl'); for (const [a, b] of parse(p.rows || '[]')) { const r = el('div'); r.append(el('dt', '', a), el('dd', '', b)); dl.append(r); } d.append(dl);
    const ls = parse(p.links || '[]').filter(l => /^https:\/\//.test(l[1]));
    if (ls.length) { const w = el('div', 'links'); w.append(el('dt', '', 'Sources (need signal)')); for (const [t, u] of ls) { const a = el('a', '', t); a.href = u; a.target = '_blank'; a.rel = 'noopener'; w.append(a); } d.append(w); }
    body.append(d);
  }
  $('sheet').hidden = false; $('sheet').scrollTop = 0; drawGo();
}
const far = (f, x, y) => { const q = map.project(f.geometry.coordinates); return Math.hypot(q.x - x, q.y - y); };
function drawGo() {
  if (!map || !map.getSource('go')) return;
  const n = $('nav'), ok = selected && me;
  map.getSource('go').setData({ type: 'FeatureCollection', features: ok ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [me.c, selected] } }] : [] });
  if (n && selected) { if (me) { const [d, b] = distBear(me.c, selected); n.textContent = `${fmtD(d)} ${compass(b)} of you (${Math.round(b) % 360}°)`; } else n.textContent = 'Turn on location to see how far it is'; }
}

/* ---------- location ---------- */
function setFollow(v) { follow = v; $('bloc').dataset.on = watch == null ? '' : v ? 'follow' : 'on'; }
$('bloc').addEventListener('click', () => {
  askCompass();
  if (watch == null) return startGPS();
  setFollow(true); if (me) centre(true);
});
$('bnorth').addEventListener('click', () => map.easeTo({ bearing: 0 }));
function centre(zoom) { map.easeTo({ center: me.c, zoom: zoom ? Math.max(map.getZoom(), 14.5) : map.getZoom(), duration: 500 }); }
function say(s, a, b) { $('status').dataset.s = s; $('s1').textContent = a; $('s2').textContent = b; }
function startGPS() {
  if (!navigator.geolocation) return say('near', 'This browser has no location', 'Open the app on your phone.');
  if (watch != null) navigator.geolocation.clearWatch(watch);
  if (!me) say('off', 'Finding you…', 'This can take a minute with no signal. Stand in the open.');
  watch = navigator.geolocation.watchPosition(fix, fail, { enableHighAccuracy: true, maximumAge: 2000, timeout: 60000 });
  setFollow(true);
}
function fail(e) {
  if (e.code === 1) {
    navigator.geolocation.clearWatch(watch); watch = null; setFollow(false); store.set('gps', false);
    say('near', 'Location is not allowed', 'On iPhone, open Settings, Privacy & Security, Location Services. Turn it on, set Safari Websites to While Using, and turn on Precise Location. Then tap the target button.');
  } else if (!me) say('near', 'No position yet', 'Still trying. Stand in the open with a clear view of the sky.');
}
function fix(p) {
  const first = !me, { longitude, latitude, accuracy } = p.coords;
  me = { c: [longitude, latitude], acc: accuracy, t: Date.now() };
  store.set('gps', true);
  if (!marker) {
    const d = el('div', 'me'); arrow = el('i'); arrow.hidden = true; d.append(arrow);
    marker = new maplibregl.Marker({ element: d }).setLngLat(me.c).addTo(map);
  }
  marker.setLngLat(me.c); marker.getElement().classList.remove('stale');
  const ring = [], kx = mLon(latitude);
  for (let i = 0; i <= 48; i++) ring.push([longitude + accuracy * Math.cos(i * Math.PI / 24) / kx, latitude + accuracy * Math.sin(i * Math.PI / 24) / mLat(latitude)]);
  const put = () => map.getSource('me').setData({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } });
  if (map.getSource('me')) put(); else map.once('load', put);
  if (follow) centre(first);
  drawGo(); report();
}
function report() {
  if (!me) return;
  const [lon, lat] = me.c, [w, s, e, n] = pack.bbox, acc = Math.round(me.acc), old = Math.round((Date.now() - me.t) / 1000);
  const tail = `${lat.toFixed(5)}, ${lon.toFixed(5)}. GPS good to ${fmtD(acc)}.`;
  if (old > 45) { marker.getElement().classList.add('stale'); return say('near', 'Lost your position', `Last seen ${old < 120 ? old + ' seconds' : Math.round(old / 60) + ' minutes'} ago at ${lat.toFixed(5)}, ${lon.toFixed(5)}.`); }
  if (lon < w || lon > e || lat < s || lat > n) return say('near', 'Outside the mapped area', 'This map has no boundaries here. ' + tail);
  if (me.acc > 200) return say('near', 'Position is too rough to check', `Wait for a better fix. ${tail}`);
  const g = ground(lon, lat), h = g.inside.filter(a => a.kind === 'heritage'), l = g.inside.filter(a => a.kind === 'live');
  if (h.length) return say('heritage', 'Heritage place: do not detect or dig', `${names(h)}${l.length ? ', and live tenement ' + names(l) : ''}. ${tail}`);
  if (l.length) return say('live', 'On live tenement ' + names(l), tail);
  const nr = g.near, what = nr && (nr.kind === 'live' ? 'live tenement ' : 'heritage place ') + nr.title;
  if (nr && nr.d < me.acc + 25) return say('near', `Too close to call: line is ${fmtD(nr.d)} away`, `Next to ${what}. ${tail}`);
  say('clear', 'No live tenement here', `As of ${pack.asof}. ${nr ? `Nearest line is ${fmtD(nr.d)} away, ${what}. ` : 'No keep-out line within 2 km. '}${tail}`);
}
setInterval(() => { if (me && Date.now() - me.t > 45000) report(); }, 5000);
/* iPhones pause location while the app is in the background, so start it again on return. */
document.addEventListener('visibilitychange', () => { if (!document.hidden && watch != null) { const f = follow; startGPS(); setFollow(f); } });

let compassOn = false;
function askCompass() {
  if (compassOn || typeof DeviceOrientationEvent === 'undefined') return;
  const go = () => {
    if (compassOn) return; compassOn = true;
    addEventListener('deviceorientation', e => { if (e.webkitCompassHeading >= 0) { heading = e.webkitCompassHeading; drawArrow(); } });
  };
  if (DeviceOrientationEvent.requestPermission) DeviceOrientationEvent.requestPermission().then(r => r === 'granted' && go()).catch(() => {}); else go();
}
function drawArrow() { if (arrow && heading != null) { arrow.hidden = false; arrow.style.transform = `rotate(${heading - map.getBearing()}deg)`; } }

/* ---------- setup ---------- */
function showSetup(back) { $('setup').hidden = false; $('homescreen').hidden = !isIOS || standalone; $('cancel').hidden = !back; $('err').hidden = true; $('prog').hidden = true; $('pick').hidden = false; }
$('cancel').addEventListener('click', () => { $('setup').hidden = true; });
$('file').addEventListener('change', async ev => {
  const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  $('err').hidden = true; $('pick').hidden = true; $('cancel').hidden = true; $('prog').hidden = false; $('bar').value = 0; $('progt').textContent = 'Reading the file…';
  try {
    try { await navigator.storage?.persist?.(); } catch {}
    await importPack(f, v => { $('bar').value = v; $('progt').textContent = `Saving to this phone, ${Math.round(v * 100)}%. Keep the app open.`; });
    store.set('view', null); location.reload();
  } catch (e) {
    showSetup(!!map); $('err').textContent = e && e.message || 'The map could not be saved. Try again.'; $('err').hidden = false;
  }
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
openDB().then(db => req(db.transaction('meta').objectStore('meta').get('current'))).then(cur => cur ? start(cur) : showSetup(false))
  .catch(e => { showSetup(false); $('err').textContent = 'The saved map could not be opened. ' + (e && e.message || ''); $('err').hidden = false; });
}
