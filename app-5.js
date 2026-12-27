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

const APP = 5;

/* ---------- the iPhone app ----------
   The same page runs in Safari and inside the iPhone app. The iPhone app keeps recording while the phone is
   locked, writes each position to its own log, and hands the log over when this page is awake again. */
const native = window.webkit?.messageHandlers?.fieldmap || null;
const ask = (what, data) => native.postMessage({ what, ...data });
const uid = () => crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
const geo = !native ? navigator.geolocation : {
  watchPosition(ok, no) { this.ok = ok; this.no = no; ask('watch'); return 1; },
  clearWatch() { this.ok = this.no = null; ask('unwatch'); }
};
if (native) window.fieldmapNative = {
  fix: f => geo.ok?.({ coords: { longitude: f.lon, latitude: f.lat, accuracy: f.acc }, timestamp: f.t }),
  fail: code => geo.no?.({ code }),
  heading: h => { heading = h; drawArrow(); },
  pull: () => pullLog()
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
/* Finds live in their own database, so loading a new map file never touches them. */
let fdbp, finds = [], live = null, steps = [];
function openFinds() {
  return fdbp ||= new Promise((ok, no) => {
    const r = indexedDB.open('fieldmap-finds', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('items', { keyPath: 'id' }); r.result.createObjectStore('steps', { autoIncrement: true }); };
    r.onsuccess = () => ok(r.result); r.onerror = () => { fdbp = null; no(r.error); };
  });
}
async function putFinds(items, gone = []) {
  const t = (await openFinds()).transaction('items', 'readwrite', { durability: 'strict' }), s = t.objectStore('items');
  items.forEach(i => s.put(i)); gone.forEach(i => s.delete(i));
  await done(t); await loadFinds(); mirror();
}
/* Photos have their own database. A point holds only the ids of its photos. */
let pdbp;
function openPhotos() {
  return pdbp ||= new Promise((ok, no) => {
    const r = indexedDB.open('fieldmap-photos', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('photos');
    r.onsuccess = () => ok(r.result); r.onerror = () => { pdbp = null; no(r.error); };
  });
}
const getPhoto = async id => req((await openPhotos()).transaction('photos').objectStore('photos').get(id));
async function putPhotos(add) { // [id, bytes]
  if (!add.length) return;
  const t = (await openPhotos()).transaction('photos', 'readwrite', { durability: 'strict' });
  for (const [id, buf] of add) t.objectStore('photos').put(buf, id);
  await done(t);
  if (native) for (const [id, buf] of add) await ask('photo', { id, data: await b64(buf) });
}
async function dropPhotos(ids) {
  if (!ids.length) return;
  const t = (await openPhotos()).transaction('photos', 'readwrite'); ids.forEach(id => t.objectStore('photos').delete(id)); await done(t);
  if (native) for (const id of ids) ask('unphoto', { id }).catch(() => {});
}
const b64 = buf => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = () => no(r.error); r.readAsDataURL(new Blob([buf])); });
/* The iPhone app also keeps a plain copy of everything in its Files folder. */
const mirror = () => { if (native) ask('mirror', { text: backupText().text }).catch(() => {}); };
async function loadFinds() { finds = await req((await openFinds()).transaction('items').objectStore('items').getAll()); live = finds.find(i => i.live) || null; drawFinds(); drawCar(); trip(); }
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
const MINE = '#ff2bd6';
/* The kinds of point you can save. The white ring sets them apart from the research points, which have a black one. */
const KINDS = { gold: ['Gold', '#ffc400'], track: ['Track', '#2fd14f'], curious: ['Curious', '#8b3dff'], other: ['Other', '#8c8c8c'] };
const kindOf = i => KINDS[i.kind] ? i.kind : 'other';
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
let toggles = [], taps = [], pack, map, me = null, follow = false, watch = null, heading = null, selected = null, marker, arrow;
const names = a => [...new Set(a.map(x => x.title))].slice(0, 3).join(', ');

async function start(cur) {
  pack = JSON.parse(cur.head);
  prepAreas(pack);
  toggles = [{ group: 'My finds', name: 'Finds', on: true, layers: ['find', 'find-t', 'find-m', 'tline'], swatch: { dot: KINDS.gold[1] } }, { group: 'My finds', name: 'Trails', on: true, layers: ['trail', 'gap', 'gap-t'], swatch: { line: MINE } }, ...pack.toggles.map(t => ({ ...t, layers: [...t.layers, ...t.layers.map(l => 'mark-' + l)] }))];
  taps = ['finds', ...pack.taps, 'trails'];
  const db = await openDB();
  maplibregl.addProtocol('tile', async p => {
    const data = await req(db.transaction('tiles').objectStore('tiles').get(cur.id + '/' + p.url.slice(7)));
    if (!data) throw new Error('no tile');
    return { data };
  });
  const sources = { sat: { type: 'raster', tiles: ['tile://{z}/{x}/{y}'], tileSize: 256, minzoom: pack.minzoom, maxzoom: pack.maxzoom, bounds: pack.bbox } };
  for (const [k, d] of Object.entries(pack.sources)) sources[k] = { type: 'geojson', data: d, tolerance: 0.2 };
  const empty = { type: 'FeatureCollection', features: [] };
  sources.finds = { type: 'geojson', data: empty }; sources.trails = { type: 'geojson', data: empty, tolerance: 0.2 }; sources.gaps = { type: 'geojson', data: empty };
  sources.marks = { type: 'geojson', data: empty }; sources.tlines = { type: 'geojson', data: empty };
  sources.me = { type: 'geojson', data: empty }; sources.go = { type: 'geojson', data: empty };
  const off = store.get('toggles', {});
  const on = t => off[t.name] ?? t.on;
  const layers = [{ id: 'bg', type: 'background', paint: { 'background-color': '#4a2c20' } }, ...pack.layers.map(l => ({ ...l }))];
  const font = { 'text-font': ['Helvetica Neue Bold'], 'text-size': 14 };
  layers.push(
    { id: 'gap', type: 'line', source: 'gaps', paint: { 'line-color': '#fff', 'line-width': 2, 'line-dasharray': [1, 4] } },
    { id: 'gap-t', type: 'symbol', source: 'gaps', minzoom: 13, layout: { ...font, 'text-size': 13, 'symbol-placement': 'line-center', 'text-field': 'Gap: not recorded', 'text-allow-overlap': true }, paint: { 'text-color': '#fff', 'text-halo-color': '#000', 'text-halo-width': 1.6 } },
    { id: 'find', type: 'circle', source: 'finds', paint: { 'circle-color': ['match', ['get', 'kind'], ...Object.entries(KINDS).flatMap(([k, v]) => [k, v[1]]), KINDS.other[1]], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 5, 12, 9, 16, 13], 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } },
    { id: 'find-t', type: 'symbol', source: 'finds', minzoom: 10, layout: { ...font, 'text-field': ['get', 'title'], 'text-offset': [0, -1.1], 'text-anchor': 'bottom', 'text-max-width': 12 }, paint: { 'text-color': '#fff', 'text-halo-color': '#000', 'text-halo-width': 1.6 } });
  /* A tick or a cross sits on top of the point it belongs to, and is hidden along with it. */
  const mark = (id, source, more) => ({ id, type: 'symbol', source, ...more, layout: { 'icon-image': ['concat', 'mark-', ['get', 'mark']], 'icon-size': ['interpolate', ['linear'], ['zoom'], 8, .32, 12, .58, 16, .85], 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
  for (const l of pack.layers) if (l.source === 'pts' && l.type === 'circle') layers.splice(layers.findIndex(x => x.id === 'gap'), 0, mark('mark-' + l.id, 'marks', l.filter ? { filter: l.filter } : {}));
  layers.push(mark('find-m', 'finds', { filter: ['has', 'mark'] }));
  for (const t of toggles) if (!on(t)) for (const l of layers) if (t.layers.includes(l.id)) l.layout = { ...l.layout, visibility: 'none' };
  const firstPt = layers.findIndex(l => l.source === 'pts');
  layers.splice(firstPt < 0 ? layers.length : firstPt, 0,
    { id: 'trail', type: 'line', source: 'trails', layout: { 'line-join': 'round', 'line-cap': 'round', ...(on(toggles[1]) ? {} : { visibility: 'none' }) }, paint: { 'line-color': MINE, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.5, 14, 3, 17, 5] } },
    { id: 'tline', type: 'line', source: 'tlines', layout: { 'line-join': 'round', ...(on(toggles[0]) ? {} : { visibility: 'none' }) }, paint: { 'line-color': KINDS.track[1], 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2, 14, 4], 'line-dasharray': [2, 1.2] } },
    { id: 'acc', type: 'fill', source: 'me', paint: { 'fill-color': '#3d8bff', 'fill-opacity': .22 } },
    { id: 'go', type: 'line', source: 'go', paint: { 'line-color': '#3d8bff', 'line-width': 4, 'line-dasharray': [1.5, 1] } });
  const [w, s, e, n] = pack.bbox, view = store.get('view');
  map = new maplibregl.Map({
    container: 'map', style: { version: 8, sources, layers }, attributionControl: false, minZoom: 6.5, maxZoom: 19, pitchWithRotate: false, touchPitch: false,
    maxBounds: [[w - 1.2, s - 1], [e + 1.2, n + 1]],
    ...(view ? { center: view.c, zoom: view.z } : { bounds: [[pack.view[0], pack.view[1]], [pack.view[2], pack.view[3]]], fitBoundsOptions: { padding: { top: 60, left: 30, right: 30, bottom: 130 } } })
  });
  window.fieldmap = map;
  for (const m of ['good', 'bad']) map.addImage('mark-' + m, markIcon(m), { pixelRatio: 2 });
  map.addControl(new maplibregl.ScaleControl({ maxWidth: 110 }), 'top-left');
  map.on('moveend', () => store.set('view', { c: map.getCenter().toArray(), z: map.getZoom() }));
  map.on('dragstart', () => setFollow(false));
  map.on('rotate', () => { $('bnorth').hidden = Math.abs(map.getBearing()) < 1; $('bnorth').firstElementChild.style.transform = `rotate(${-map.getBearing()}deg)`; drawArrow(); });
  map.on('click', tap); map.on('load', drawFinds); map.on('move', aimNote); holdToSave();
  buildLayers(on);
  $('setup').hidden = true; $('ui').hidden = false;
  resume().catch(() => toast('Your saved finds could not be read. Close the app and open it again.'));
  if (store.get('gps', false) && watch == null) startGPS();
}

/* ---------- layer switches ---------- */
function buildLayers(on) {
  const body = $('lbody'); body.textContent = '';
  const groups = [...new Set(toggles.map(t => t.group))], saved = () => store.get('toggles', {});
  const set = (t, v) => { store.set('toggles', { ...saved(), [t.name]: v }); for (const l of t.layers) map.setLayoutProperty(l, 'visibility', v ? 'visible' : 'none'); };
  for (const g of groups) {
    const ts = toggles.filter(t => t.group === g), boxes = [];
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
    if (g === 'My finds') { const d = el('div'); d.id = 'mine'; body.append(d); drawMine(); }
  }
  const f = el('div', 'foot'), ready = el('p');
  f.append(el('p', '', 'Map: ' + pack.title), el('p', '', 'App version ' + APP), ready);
  const swReady = native ? Promise.resolve(true) : 'serviceWorker' in navigator ? Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(r, 20000))]) : Promise.resolve();
  ready.textContent = 'Checking that everything is saved on this phone…';
  swReady.then(r => { ready.textContent = r ? 'Everything is saved on this phone and works offline.' : 'The app itself is not saved for offline use yet. Open it once with signal and check here again.'; });
  for (const c of pack.credits) f.append(el('p', '', c));
  const b = el('button', 'plain', 'Load a newer map file'); b.addEventListener('click', () => { closeSheets(); showSetup(true); }); f.append(b); body.append(f);
}

/* ---------- details ---------- */
function closeSheets() { $('form').hidden = $('aim').hidden = true; $('sheet').hidden = $('layers').hidden = true; selected = null; drawGo(); }
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', closeSheets);
$('blayers').addEventListener('click', () => { closeSheets(); drawMine(); $('layers').hidden = false; });
const parse = s => { try { return JSON.parse(s); } catch { return []; } };
function tap(e) {
  if (!$('form').hidden) return;
  const { x, y } = e.point, seen = new Set(), found = [];
  const vis = map.getStyle().layers.filter(l => taps.includes(l.source) && l.type !== 'symbol' && map.getLayoutProperty(l.id, 'visibility') !== 'none');
  for (const s of taps) {
    const ids = vis.filter(l => l.source === s).map(l => l.id); if (!ids.length) continue;
    const small = s === 'finds' || s === 'trails' || s === 'pts' || s === 'ended' || s === 'trk';
    let fs = map.queryRenderedFeatures(small ? [[x - 16, y - 16], [x + 16, y + 16]] : [x, y], { layers: ids });
    if (s === 'finds' || s === 'pts' || s === 'ended') fs = fs.sort((a, b) => far(a, x, y) - far(b, x, y)).slice(0, 1);
    for (const f of fs) { const k = s + (f.properties.id || f.properties.title); if (!seen.has(k)) { seen.add(k); found.push({ s, f }); } }
  }
  closeSheets(); if (!found.length) return;
  const body = $('sbody'); body.textContent = '';
  for (const { s, f } of found.slice(0, 8)) {
    const p = f.properties, d = el('div', 'item');
    d.append(el('h2', '', (s === 'live' ? 'Live tenement ' : s === 'pend' ? 'Application ' : s === 'her' ? 'Heritage place ' : s === 'ended' ? 'Ended ' : '') + p.title));
    if (f.geometry.type === 'Point' && !selected) { selected = f.geometry.coordinates; const n = el('span', 'nav'); n.id = 'nav'; d.append(n); }
    for (const t of parse(p.text || '[]')) d.append(el('p', '', t));
    if (s === 'pts') d.append(markButtons(markOf(f))); if (s === 'finds') d.append(...mineExtras(p.id));
    const dl = el('dl'); for (const [a, b] of parse(p.rows || '[]')) { const r = el('div'); r.append(el('dt', '', a), el('dd', '', b)); dl.append(r); } d.append(dl);
    if (s === 'finds' || s === 'trails') d.append(mineActions(p.id));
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
  if (!geo) return say('near', 'This browser has no location', 'Open the app on your phone.');
  if (watch != null) geo.clearWatch(watch);
  if (!me) say('off', 'Finding you…', 'This can take a minute with no signal. Stand in the open.');
  watch = geo.watchPosition(fix, fail, { enableHighAccuracy: true, maximumAge: 2000, timeout: 60000 });
  setFollow(true);
}
function fail(e) {
  if (e.code === 1) {
    geo.clearWatch(watch); watch = null; setFollow(false); store.set('gps', false);
    say('near', 'Location is not allowed', `On iPhone, open Settings, Privacy & Security, Location Services. Turn it on, set ${native ? 'Field map' : 'Safari Websites'} to While Using, and turn on Precise Location. Then tap the target button.`);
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
  drawGo(); report(); if (native) pullLog(); else if (Date.now() - p.timestamp <= 15000) hear({ c: me.c, acc: accuracy, t: me.t }); trip();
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
setInterval(trip, 5000);
setInterval(() => { if (me && Date.now() - me.t > 45000) report(); }, 5000);
/* iPhones pause location while the app is in the background, so start it again on return. */
document.addEventListener('visibilitychange', () => { if (document.hidden) { cut = !native; return; } if (native) pullLog(); keepAwake(); trip(); if (!document.hidden && watch != null) { const f = follow; startGPS(); setFollow(f); } });

let compassOn = false;
function askCompass() {
  if (native) return void ask('compass');
  if (compassOn || typeof DeviceOrientationEvent === 'undefined') return;
  const go = () => {
    if (compassOn) return; compassOn = true;
    addEventListener('deviceorientation', e => { if (e.webkitCompassHeading >= 0) { heading = e.webkitCompassHeading; drawArrow(); } });
  };
  if (DeviceOrientationEvent.requestPermission) DeviceOrientationEvent.requestPermission().then(r => r === 'granted' && go()).catch(() => {}); else go();
}
function drawArrow() { if (arrow && heading != null) { arrow.hidden = false; arrow.style.transform = `rotate(${heading - map.getBearing()}deg)`; } }

/* ---------- my finds and trails ---------- */
const g2 = n => String(+n.toFixed(2)), pad = n => String(n).padStart(2, '0');
const localNow = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const nice = w => { const d = new Date(w.length === 10 ? w + 'T00:00' : w); return isNaN(d) ? w : d.toLocaleString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', ...(w.length > 10 ? { hour: 'numeric', minute: '2-digit' } : {}) }); };
const findTitle = i => [i.name, i.grams != null ? g2(i.grams) + ' g' : ''].filter(Boolean).join(', ') || KINDS[kindOf(i)][0];
function drawFinds() {
  if (!map || !map.getSource('finds')) return;
  const f = (i, title, rows) => ({ type: 'Feature', geometry: i.geometry, properties: { id: i.id, kind: kindOf(i), ...(i.mark && i.kind !== 'gold' ? { mark: i.mark } : {}), title, text: JSON.stringify(i.note ? [i.note] : []), rows: JSON.stringify(rows.filter(r => r[1])) } });
  const fc = features => ({ type: 'FeatureCollection', features });
  map.getSource('finds').setData(fc(finds.filter(i => i.type === 'find').map(i => f(i, findTitle(i), [
    ['What', KINDS[kindOf(i)][0]], ['Weight', i.grams != null && g2(i.grams) + ' g'], ['Depth', i.depth != null && g2(i.depth) + ' cm'], ['When', i.when && nice(i.when)],
    ['Position', `${i.geometry.coordinates[1].toFixed(6)}, ${i.geometry.coordinates[0].toFixed(6)}${i.acc ? `, GPS good to ${fmtD(i.acc)}` : ''}`]]))));
  drawTrails(); drawMarks(); drawTrackLines();
  drawMine();
}
const segs = g => g.type === 'LineString' ? [g.coordinates] : g.coordinates;
const lenOf = ss => ss.reduce((a, s) => a + s.reduce((b, c, i) => i ? b + distBear(s[i - 1], c)[0] : 0, 0), 0);
function drawTrails() {
  if (!map || !map.getSource('trails')) return;
  const all = finds.filter(i => i.type === 'trail' && !i.live), out = [], gaps = [];
  if (live) all.push({ ...live, name: 'Trail being recorded', geometry: compile() });
  for (const i of all) {
    const ss = segs(i.geometry), rows = [['When', i.when && nice(i.when)], ['Length', fmtD(lenOf(ss)) + (ss.length > 1 ? `, not counting ${ss.length - 1} gap${ss.length > 2 ? 's' : ''}` : '')]].filter(r => r[1]);
    const lines = ss.map(s => s.length > 1 ? s : [s[0], s[0]]);
    if (lines.length) out.push({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: lines }, properties: { id: i.id, title: i.name || 'Trail', text: JSON.stringify(i.note ? [i.note] : []), rows: JSON.stringify(rows) } });
    for (let k = 1; k < ss.length; k++) gaps.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [ss[k - 1].at(-1), ss[k][0]] } });
  }
  map.getSource('trails').setData({ type: 'FeatureCollection', features: out });
  map.getSource('gaps').setData({ type: 'FeatureCollection', features: gaps });
}
const unsaved = () => { const b = store.get('backedUp', {}); return finds.filter(i => !i.live && b[i.id] !== i.edited).length; };
function drawMine() {
  const d = $('mine'); if (!d) return; d.textContent = '';
  const fs = finds.filter(i => i.type === 'find'), gold = fs.filter(i => i.kind === 'gold'), n = unsaved();
  const w = gold.reduce((a, i) => a + (i.grams || 0), 0);
  d.append(el('p', 'key', finds.length ? `${gold.length} gold find${gold.length === 1 ? '' : 's'}, ${g2(w)} g in all. ` + (n ? `${n} item${n === 1 ? '' : 's'} not backed up.` : 'All backed up.') : 'Nothing saved yet. Tap the plus button, or hold a finger on the map, to save a point.'));
  const k = el('p', 'key'); for (const [id, [t, c]] of Object.entries(KINDS)) { const b = el('b', 'mine'), m = fs.filter(i => kindOf(i) === id).length; b.style.background = c; k.append(b, t + (m ? ` ${m}` : '')); } d.append(k);
  const a = el('div', 'acts'), b1 = el('button', 'plain', 'Export finds and trails'), b2 = el('button', 'plain', 'Add from a file');
  b1.addEventListener('click', backup); b2.addEventListener('click', () => $('ffile').click());
  if (finds.length) a.append(b1); a.append(b2); d.append(a);
  if (finds.length) d.append(el('p', 'key', native ? 'Deleting the app deletes your finds, so back them up first. A copy is also in Files, under On My iPhone, Field map.' : 'Deleting the Field map icon deletes your finds, so back them up first.'));
}

/* ---------- tick or cross ---------- */
function markIcon(m) {
  const n = 72, c = Object.assign(document.createElement('canvas'), { width: n, height: n }), g = c.getContext('2d');
  g.lineCap = g.lineJoin = 'round'; g.beginPath();
  if (m === 'good') { g.moveTo(16, 38); g.lineTo(30, 53); g.lineTo(57, 19); } else { g.moveTo(18, 18); g.lineTo(54, 54); g.moveTo(54, 18); g.lineTo(18, 54); }
  for (const [w, s] of [[22, '#000'], [12, '#fff']]) { g.lineWidth = w; g.strokeStyle = s; g.stroke(); }
  return g.getImageData(0, 0, n, n);
}
/* Reported points, and your own track, curious and other points, can be ticked or crossed. No mark means not checked,
   or still unsure. A mark on a reported point is kept with your own data by the exact spot, so it stays when a newer map
   file comes in, and can never land on a different point. */
const spotOf = c => 'mark:' + c[0].toFixed(5) + ',' + c[1].toFixed(5);
const reported = () => pack.sources.pts?.features || [];
function markOf(f) {
  const c = f.geometry.coordinates, g = reported().map(q => q.geometry.coordinates).reduce((a, q) => distBear(q, c)[0] < distBear(a, c)[0] ? q : a), id = spotOf(g); // the drawn position is slightly rounded
  return finds.find(i => i.id === id) || { id, type: 'mark', kind: 'other', name: f.properties.title, note: '', grams: null, depth: null, when: '', acc: null, geometry: { type: 'Point', coordinates: g.slice(0, 2) } };
}
function drawMarks() {
  const by = new Map(finds.filter(i => i.type === 'mark').map(i => [i.id, i.mark]));
  map.getSource('marks').setData({ type: 'FeatureCollection', features: reported().filter(f => by.has(spotOf(f.geometry.coordinates))).map(f => ({ type: 'Feature', geometry: f.geometry, properties: { ...f.properties, mark: by.get(spotOf(f.geometry.coordinates)) } })) });
}
function markButtons(i) {
  const d = el('div', 'marks'), bs = [['good', '✓ Good'], ['bad', '✗ Not worth it']].map(([m, t]) => {
    const b = el('button', m, t); b.setAttribute('aria-pressed', i.mark === m);
    b.addEventListener('click', async () => {
      const { mark, ...rest } = finds.find(x => x.id === i.id) || i, now = mark === m ? null : m;
      try {
        if (!now && rest.type === 'mark') await putFinds([], [rest.id]); else await putFinds([{ ...rest, ...(now ? { mark: now } : {}), edited: Date.now() }]);
        for (const [x, y] of bs) y.setAttribute('aria-pressed', now === x);
      } catch { toast('It was not saved. Try again.'); }
    });
    return [m, b];
  });
  d.append(...bs.map(b => b[1])); return d;
}

/* ---------- track points joined into a line ---------- */
const trackPts = () => finds.filter(i => i.type === 'find' && i.kind === 'track' && i.made).sort((a, b) => a.made - b.made);
const follows = (a, b) => b.made - a.made < 30 * 60e3 && distBear(a.geometry.coordinates, b.geometry.coordinates)[0] < 5000;
/* The track points dropped one after another around this one. */
function runOf(i) {
  const all = trackPts(), k = all.findIndex(x => x.id === i.id); if (k < 0) return [];
  let a = k, b = k; while (a > 0 && follows(all[a - 1], all[a])) a--; while (b < all.length - 1 && follows(all[b], all[b + 1])) b++;
  return all.slice(a, b + 1);
}
const trackLines = () => [...trackPts().filter(i => i.line).reduce((m, i) => m.set(i.line, [...(m.get(i.line) || []), i]), new Map())].filter(([, v]) => v.length > 1)
  .map(([id, v]) => ({ type: 'Feature', properties: { id, type: 'line', title: 'Track to follow', fieldmap: 1 }, geometry: { type: 'LineString', coordinates: v.map(i => i.geometry.coordinates) } }));
const drawTrackLines = () => map.getSource('tlines').setData({ type: 'FeatureCollection', features: trackLines() });
function lineButton(i) {
  const run = i.line ? trackPts().filter(x => x.line === i.line) : runOf(i); if (run.length < 2) return null;
  const b = el('button', 'plain', i.line ? 'Remove the line' : `Join ${run.length} points into a line`);
  b.addEventListener('click', async () => {
    const line = i.line ? undefined : uid();
    try { await putFinds(finds.filter(x => run.some(q => q.id === x.id)).map(({ line: _, ...x }) => ({ ...x, ...(line ? { line } : {}), edited: Date.now() }))); closeSheets(); toast(line ? `Joined ${run.length} track points.` : 'Line removed. The points are still here.'); }
    catch { toast('It was not saved. Try again.'); }
  });
  return b;
}

/* ---------- photos ---------- */
/* Makes a photo small enough to keep: at most 1600 pixels, turned the right way up, without the camera's own location data. */
async function shrink(file) {
  const u = URL.createObjectURL(file), im = new Image();
  try {
    im.src = u; await im.decode();
    const k = Math.min(1, 1600 / Math.max(im.naturalWidth, im.naturalHeight)), c = Object.assign(document.createElement('canvas'), { width: Math.round(im.naturalWidth * k), height: Math.round(im.naturalHeight * k) });
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', .82)); c.width = c.height = 0;
    return await b.arrayBuffer();
  } finally { URL.revokeObjectURL(u); }
}
/* A small picture that opens full screen. With onRemove it is in the form, where a tap on the cross takes it off. */
function thumb(id, buf, onRemove) {
  const w = el('span', 'thumb'), b = el('button'); b.type = 'button'; b.setAttribute('aria-label', 'Photo'); w.append(b);
  Promise.resolve(buf || getPhoto(id)).then(d => {
    if (!d) { b.disabled = true; b.textContent = 'Photo not on this phone'; return; }
    const im = el('img'); im.alt = ''; im.src = URL.createObjectURL(new Blob([d], { type: 'image/jpeg' })); im.onload = () => URL.revokeObjectURL(im.src); b.append(im);
    b.addEventListener('click', () => { const v = $('photoimg'); v.onload = () => URL.revokeObjectURL(v.src); v.src = URL.createObjectURL(new Blob([d], { type: 'image/jpeg' })); $('photo').hidden = false; });
  }).catch(() => { b.textContent = 'Photo could not be opened'; });
  if (onRemove) { const x = el('button', 'off', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Remove photo'); x.addEventListener('click', onRemove); w.append(x); }
  return w;
}
$('photo').addEventListener('click', () => { $('photo').hidden = true; });
let pics = []; // photos in the open form: { id, buf } with buf only for new ones
function drawPics() { $('fpics').textContent = ''; for (const p of pics) $('fpics').append(thumb(p.id, p.buf, () => { pics = pics.filter(q => q !== p); drawPics(); })); }
$('fphoto').addEventListener('change', async e => {
  const fs = [...e.target.files], form = editForm; e.target.value = ''; $('fsave').disabled = true;
  for (const f of fs) try { const buf = await shrink(f); if (form === editForm) pics.push({ id: uid(), buf }); } catch { toast('That photo could not be read.'); }
  $('fsave').disabled = false; if (form === editForm) drawPics();
});
function mineExtras(id) {
  const i = finds.find(x => x.id === id); if (!i || i.type !== 'find') return [];
  const out = i.kind === 'gold' ? [] : [markButtons(i)];
  if (i.photos?.length) { const w = el('div', 'thumbs'); w.append(...i.photos.map(p => thumb(p))); out.unshift(w); }
  return out;
}

let toastT;
function toast(t) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { $('toast').hidden = true; }, 5000); }

function mineActions(id) {
  const a = el('div', 'acts'), i = finds.find(x => x.id === id), del = el('button', 'plain danger', 'Delete');
  if (i && i.live) return a;
  if (i && i.type === 'find') { const e = el('button', 'plain', 'Edit'); e.addEventListener('click', () => openForm(finds.find(x => x.id === id))); a.append(e); const j = i.kind === 'track' && lineButton(i); if (j) a.append(j); }
  del.addEventListener('click', async () => {
    if (del.textContent === 'Delete') { del.textContent = 'Tap again to delete for good'; return; }
    const gone = finds.find(x => x.id === id)?.photos || [];
    try { await putFinds([], [id]); closeSheets(); toast('Deleted.'); dropPhotos(gone).catch(() => {}); } catch { toast('It could not be deleted. Try again.'); }
  });
  a.append(del); return a;
}

/* ---------- recording a trail ----------
   A web app gets no location while the phone is locked or another app is open. Every step is written to the
   phone as it comes in, and whenever the app was away the trail starts a new piece, so a gap is never drawn as walked. */
let cut = false, awake = null, stopT, tooRough = false;
const compile = () => { const out = []; for (const s of steps) { if (s.gap || !out.length) out.push([]); out.at(-1).push(s.c); } return { type: 'MultiLineString', coordinates: out }; };
async function resume() {
  await loadFinds();
  if (!live) return;
  steps = await req((await openFinds()).transaction('steps').objectStore('steps').getAll()); steps = steps.filter(s => s.trail === live.id);
  cut = !native; lastSeen = steps.at(-1)?.t ?? live.started; drawTrails(); startGPS();
  if (native) { await ask('record', { on: true, id: live.id }); await pullLog(); return trip(); }
  keepAwake(); trip();
  toast('Your trail is still recording. Any time the app was closed shows as a gap.');
}
async function keepAwake() {
  if (native || !live || document.hidden || awake) return;
  try { const w = await navigator.wakeLock.request('screen'); if (!live) return w.release(); awake = w; w.addEventListener('release', () => { if (awake === w) awake = null; trip(); }); } catch { awake = null; }
  trip();
}
/* Decides whether a position becomes a step of the trail. Returns the step, or nothing. */
function take({ c, acc, t: now }) {
  const last = steps.at(-1);
  if (now < lastSeen) return;
  tooRough = acc > 35; if (tooRough) return;
  c = [+c[0].toFixed(6), +c[1].toFixed(6)];
  let gap = false;
  if (last) {
    const dt = (now - last.t) / 1000, d = distBear(last.c, c)[0];
    const away = cut && (now - lastSeen) / 1000 > 15;
    if (!away && d < Math.max(5, acc * .5)) { cut = false; lastSeen = now; return; }
    gap = away || ((now - lastSeen) / 1000 > 20 && d > 40) || (last.gap && d > 40); // the first position after a gap can be an old one
    if (!gap && d / Math.max(dt, 1) > 60) return; // a jump no car could make
    if (away) toast(`Nothing was recorded for ${span(now - lastSeen)}. That part shows as a gap.`);
  }
  cut = false; lastSeen = now;
  const s = { trail: live.id, c, t: now, gap }; steps.push(s);
  return s;
}
async function keep(list) {
  try { const t = (await openFinds()).transaction('steps', 'readwrite', { durability: 'strict' }); list.forEach(s => t.objectStore('steps').add(s)); await done(t); saveBad = false; } catch { saveBad = true; }
  trip(); return !saveBad;
}
function hear(p) { if (!live) return; const s = take(p); if (s) { keep([s]); drawTrails(); } }
/* Takes in the iPhone app's log. Positions leave the log only once they are saved here. */
let pulling = null, unkept = [];
const pullLog = () => pulling ||= (async () => {
  try {
    while (live) {
      const log = await ask('log'); if (!live || !log.length) break;
      for (const [t, lon, lat, acc] of log) { if (lon == null) { cut = true; continue; } const s = take({ c: [lon, lat], acc, t }); if (s) unkept.push(s); }
      if (unkept.length) { if (!await keep(unkept)) break; unkept = []; drawTrails(); }
      await ask('drop', { count: log.length });
    }
  } catch {}
})().finally(() => { pulling = null; trip(); });
let lastSeen = 0, saveBad = false;
const span = ms => { const m = Math.round(ms / 60000); return m < 1 ? Math.round(ms / 1000) + ' seconds' : m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + m % 60 + ' min'; };
function trip() {
  const car = finds.find(i => i.type === 'car'), ok = live && watch != null && fresh() && !tooRough && !saveBad;
  $('trip').hidden = !live && !car; $('rec').hidden = $('recacts').hidden = !live; $('bpocket').hidden = !!native; $('carline').hidden = !car; $('brec').dataset.on = live ? 1 : 0;
  const where = car && (me ? (([d, b]) => d < 15 ? 'You are at the car' : `Car ${fmtD(d)} ${compass(b)} (${Math.round(b) % 360}°)${fresh() ? '' : ', from your last position'}`)(distBear(me.c, car.geometry.coordinates)) : 'Car saved. Turn on location to see the way.');
  if (car) $('carline').textContent = where;
  if (live) {
    $('rec').dataset.ok = $('pocket').dataset.ok = ok ? 1 : 0;
    const a = ok ? 'Recording your trail' : 'Not recording right now', len = `${fmtD(lenOf(compile().coordinates))}, ${span(Date.now() - live.started)}`;
    const why = saveBad ? 'The phone would not save the last step. Free up space.' : watch == null ? 'Location is off. Tap the target button.' : !fresh() ? 'No GPS position. Stand in the open.' : tooRough ? 'GPS is too rough here.' : native ? 'You can lock the phone. It keeps recording.' : awake ? 'Keep this app open. Locking the phone stops the trail.' : 'The screen may turn itself off, and that stops the trail. Set Auto-Lock to Never while you walk.';
    $('r1').textContent = $('p1').textContent = a; $('r2').textContent = `${len}. ${why}`; $('p2').textContent = len + (where ? '. ' + where : '');
  }
}
function sheet(title, texts, acts) {
  closeSheets(); const b = $('sbody'); b.textContent = ''; const d = el('div', 'item'); d.append(el('h2', '', title)); for (const t of texts) d.append(el('p', '', t));
  for (const x of acts) d.append(x); b.append(d); $('sheet').hidden = false; $('sheet').scrollTop = 0; return d;
}
const act = (cls, text, fn) => { const b = el('button', cls, text); b.addEventListener('click', async () => { try { await fn(b); } catch { toast('It was not saved. Try again.'); } }); return b; };
$('brec').addEventListener('click', () => {
  if (live) return toast('Your trail is recording. Use Stop recording to finish it.');
  if (watch == null) startGPS();
  const l = el('label', 'row'), i = el('input'); i.type = 'checkbox'; i.checked = !finds.some(x => x.type === 'car'); l.append(el('span', 'n', 'The car is here'), i);
  sheet('Record your trail', native ? ['Recording carries on when you lock the phone or use another app. It stops if you swipe Field map away in the app switcher, or if the battery runs out. Missing parts show as a gap.'] : ['Keep this app open and the screen on. An iPhone stops sending location to this app when it is locked or you switch to another app. Missing parts show as a gap.', 'Pocket screen turns the display black and ignores touches, so you can put the phone away with it still recording.'], [l, act('btn', 'Start recording', async () => {
    const add = []; if (i.checked) { if (!fresh()) return toast('No position yet. Wait for one, then start.'); add.push(carHere()); }
    const now = Date.now(); steps = []; cut = false; lastSeen = now;
    await putFinds([...add, { id: uid(), type: 'trail', live: true, started: now, when: localNow(), kind: 'other', name: '', grams: null, depth: null, note: '', acc: null, edited: now, geometry: { type: 'MultiLineString', coordinates: [] } }]);
    if (native) await ask('record', { on: true, id: live.id });
    closeSheets(); keepAwake(); setFollow(true); startGPS();
  })]);
});
$('bstop').addEventListener('click', async () => {
  const b = $('bstop');
  if (b.textContent === 'Stop recording') { b.textContent = 'Tap again to stop'; clearTimeout(stopT); stopT = setTimeout(() => { b.textContent = 'Stop recording'; }, 4000); return; }
  clearTimeout(stopT); b.textContent = 'Stop recording';
  if (native) { await pullLog(); if (saveBad) return toast('The trail could not be saved yet. It is still on the phone. Try again.'); }
  const g = compile(), walked = lenOf(g.coordinates), { live: _, ...i } = live;
  const name = 'Trail, ' + nice(i.when), item = { ...i, name, ended: Date.now(), times: steps.map(s => Math.round(s.t / 1000)), edited: Date.now(), geometry: g };
  try {
    const t = (await openFinds()).transaction(['items', 'steps'], 'readwrite', { durability: 'strict' }), s = t.objectStore('items');
    if (steps.length > 1) s.put(item); else s.delete(i.id);
    t.objectStore('steps').clear(); await done(t);
    const n = steps.length; steps = []; if (native) await ask('record', { on: false }); awake?.release(); awake = null; await loadFinds(); mirror();
    toast(n > 1 ? `Trail saved: ${fmtD(walked)}.` : 'You had not moved, so there was no trail to save.');
  } catch { toast('The trail could not be saved yet. It is still on the phone. Try again.'); }
});

/* A black screen for the pocket. Only holding the button gets out of it. */
let holdT;
$('bpocket').addEventListener('click', () => { closeSheets(); $('pocket').hidden = false; trip(); });
$('pexit').addEventListener('pointerdown', e => { try { $('pexit').setPointerCapture(e.pointerId); } catch {} clearTimeout(holdT); $('pexit').textContent = 'Keep holding…'; holdT = setTimeout(() => { $('pocket').hidden = true; letGo(); }, 2000); });
const letGo = () => { clearTimeout(holdT); $('pexit').textContent = 'Hold here for 2 seconds to go back'; };
for (const e of ['pointerup', 'pointercancel']) $('pexit').addEventListener(e, letGo);
$('pocket').addEventListener('contextmenu', e => e.preventDefault());

/* ---------- the car ---------- */
let carMarker;
const carHere = () => ({ id: 'car', type: 'car', kind: 'other', name: 'Car', note: '', grams: null, depth: null, when: localNow(), acc: Math.round(me.acc), edited: Date.now(), geometry: { type: 'Point', coordinates: me.c.map(v => +v.toFixed(7)) } });
function drawCar() {
  if (!map) return; const car = finds.find(i => i.type === 'car');
  if (!car) { carMarker?.remove(); carMarker = null; return; }
  if (!carMarker) { const d = el('div', 'car'); d.append($('bcar').firstElementChild.cloneNode(true)); d.addEventListener('click', e => { e.stopPropagation(); $('bcar').click(); }); carMarker = new maplibregl.Marker({ element: d }).setLngLat(car.geometry.coordinates).addTo(map); }
  carMarker.setLngLat(car.geometry.coordinates);
}
$('bcar').addEventListener('click', () => {
  const car = finds.find(i => i.type === 'car');
  if (watch == null) startGPS();
  const save = act(car ? 'plain' : 'btn', car ? 'Move the car to where I am' : 'The car is here', async b => {
    if (!fresh()) return toast('No position yet. Wait for one, then try again.');
    if (car && b.textContent !== 'Tap again to move it') { b.textContent = 'Tap again to move it'; return; }
    await putFinds([carHere()]); closeSheets(); toast(`Car saved. GPS good to ${fmtD(me.acc)}.`);
  });
  if (!car) return sheet('Save where the car is', ['Then you can always see how far away it is and in which direction, even if the trail has gaps.'], [save]);
  const c = car.geometry.coordinates, d = sheet('My car', [`Saved ${nice(car.when)}. ${c[1].toFixed(5)}, ${c[0].toFixed(5)}. GPS was good to ${fmtD(car.acc || 0)}.`, 'The dashed blue line is the straight way back, not a path. Follow your trail where it has no gaps.'], [save]);
  const n = el('span', 'nav'); n.id = 'nav'; d.firstChild.after(n); selected = c; drawGo();
  if (me) { const b = new maplibregl.LngLatBounds(me.c, me.c); b.extend(c); setFollow(false); map.fitBounds(b, { padding: { top: 90, left: 60, right: 60, bottom: Math.min(innerHeight * .5, $('sheet').offsetHeight + 30) }, maxZoom: 17 }); }
});

/* ---------- the form ---------- */
let editing = null, here = null, editForm = 0;
const picked = n => document.querySelector(`#find input[name=${n}]:checked`)?.value;
const pick = (n, v) => { document.querySelector(`#find input[name=${n}][value=${v}]`).checked = true; };
const fresh = () => me && Date.now() - me.t < 45000;
const aimAt = () => { const y = Math.max(60, (innerHeight - $('form').offsetHeight) / 2); $('aim').style.top = y + 'px'; return map.unproject([innerWidth / 2, y]); };
$('badd').addEventListener('click', () => openForm(null));
/* Holding a finger still on the map opens the same form, with the cross on the spot that was held. */
function holdToSave() {
  const box = map.getCanvasContainer(); let timer = null, from = null, held = false;
  const stop = () => { clearTimeout(timer); timer = null; };
  const open = (x, y) => { if ($('form').hidden) { const r = box.getBoundingClientRect(); openForm(null, map.unproject([x - r.left, y - r.top])); return true; } };
  box.addEventListener('touchstart', e => {
    stop(); if (e.touches.length > 1 || !$('form').hidden || e.target.closest('.maplibregl-marker')) return;
    from = e.touches[0];
    timer = setTimeout(() => { timer = null; map.dragPan.disable(); held = true; open(from.clientX, from.clientY); }, 550);
  }, { passive: true });
  box.addEventListener('touchmove', e => { const t = e.touches[0]; if (timer && Math.hypot(t.clientX - from.clientX, t.clientY - from.clientY) > 10) stop(); }, { passive: true });
  /* The lifted finger must not also press whatever part of the form is now under it, or drag the map off the spot. */
  for (const n of ['touchend', 'touchcancel']) box.addEventListener(n, e => { stop(); if (held) { if (e.cancelable) e.preventDefault(); if (!e.touches.length) { held = false; map.dragPan.enable(); } } }, { passive: false });
  box.addEventListener('contextmenu', e => { e.preventDefault(); if (!timer && !held && e.pointerType !== 'touch') open(e.clientX, e.clientY); });
}
function openForm(i, spot) {
  closeSheets(); editing = i; here = fresh() ? { ...me } : null;
  $('ftitle').textContent = i ? 'Edit this point' : 'Save a point'; $('lkeep').hidden = !i; $('ferr').hidden = true;
  editForm++; pics = (i?.photos || []).map(id => ({ id })); drawPics();
  $('fgrams').value = i?.grams ?? ''; $('fdepth').value = i?.depth ?? ''; $('fname').value = i?.name ?? ''; $('fnote').value = i?.note ?? '';
  $('fwhen').value = i ? (i.when?.length === 10 ? i.when + 'T00:00' : i.when || '') : localNow();
  pick('kind', kindOf(i || { kind: store.get('lastKind', 'gold') })); pick('at', i ? 'keep' : here && !spot ? 'me' : 'aim');
  $('form').hidden = false; $('form').scrollTop = 0; formChanged();
  if (spot) { aimAt(); const p = map.project(spot); map.panBy([p.x - innerWidth / 2, p.y - parseFloat($('aim').style.top)], { duration: 0 }); aimNote(); }
}
function formChanged() {
  if (picked('at') === 'aim') setFollow(false);
  $('fsize').hidden = picked('kind') !== 'gold'; $('aim').hidden = picked('at') !== 'aim'; aimNote();
}
function aimNote() {
  if ($('form').hidden) return;
  const at = picked('at'), f = c => `${c[1].toFixed(5)}, ${c[0].toFixed(5)}`;
  if (at === 'aim') $('fpos').textContent = 'Drag the map to put the cross on the spot. ' + f(aimAt().toArray());
  else if (at === 'me') $('fpos').textContent = here ? `${f(here.c)}. GPS good to ${fmtD(here.acc)}.` : 'No position yet. Turn on location, or use the cross.';
  else $('fpos').textContent = f(editing.geometry.coordinates);
}
for (const [k, v] of Object.entries(KINDS)) document.querySelector(`#find input[value=${k}] + span i`).style.background = v[1];
for (const r of document.querySelectorAll('#find input[type=radio]')) r.addEventListener('change', () => { if (r.value === 'me') here = fresh() ? { ...me } : null; formChanged(); });
$('fcancel').addEventListener('click', closeSheets);
const num = s => { s = s.trim().replace(',', '.'); if (!s) return null; const n = Number(s); return n >= 0 && isFinite(n) ? n : NaN; };
$('find').addEventListener('submit', async e => {
  e.preventDefault();
  const bad = m => { $('ferr').textContent = m; $('ferr').hidden = false; $('ferr').scrollIntoView({ block: 'nearest' }); };
  const kind = picked('kind'), at = picked('at'), grams = kind === 'gold' ? num($('fgrams').value) : null, depth = kind === 'gold' ? num($('fdepth').value) : editing && editing.kind !== 'gold' ? editing.depth ?? null : null;
  if (Number.isNaN(grams)) return bad('Enter the weight as a number, such as 0.3.');
  if (Number.isNaN(depth)) return bad('Enter the depth as a number, such as 15.');
  if (at === 'me' && !here) return bad('There is no position yet. Turn on location, or use the cross.');
  let c, acc = null;
  if (at === 'me') { c = here.c; acc = Math.round(here.acc); } else if (at === 'aim') c = aimAt().toArray(); else { c = editing.geometry.coordinates; acc = editing.acc ?? null; }
  const photos = pics.map(p => p.id), lost = (editing?.photos || []).filter(p => !photos.includes(p)), made = editing ? editing.made : Date.now();
  const before = !editing && kind === 'track' ? trackPts().at(-1) : null; // a joined line grows as you drop more points
  const item = { ...editing, ...(made ? { made } : {}), photos, id: editing?.id || uid(), type: 'find', kind, name: $('fname').value.trim(), grams, depth, note: $('fnote').value.trim(), when: $('fwhen').value, acc, edited: Date.now(), geometry: { type: 'Point', coordinates: c.map(v => +v.toFixed(7)) } };
  if (kind === 'gold') delete item.mark;
  if (before?.line && follows(before, item)) item.line = before.line;
  $('fsave').disabled = true;
  try {
    await putPhotos(pics.filter(p => p.buf).map(p => [p.id, p.buf])); await putFinds([item]); dropPhotos(lost).catch(() => {}); if (!editing) store.set('lastKind', kind); closeSheets();
    if ((store.get('toggles', {}).Finds ?? true) === false) $('lbody').querySelector('input').click();
    toast(`Saved on this phone: ${findTitle(item)}.`);
  } catch (x) { bad('It was not saved. ' + (x && x.message || 'Try again.')); }
  $('fsave').disabled = false;
});

/* ---------- backup file (GeoJSON, so QGIS opens it too) ---------- */
function backupText() {
  const all = finds.map(i => i.live ? { ...i, live: undefined, name: 'Trail so far', geometry: compile() } : i).filter(i => i.type !== 'trail' || i.geometry.coordinates.length);
  return { all, text: JSON.stringify({ type: 'FeatureCollection', features: [...all.map(({ geometry, ...p }) => ({ type: 'Feature', properties: { ...p, ...(p.photos ? { photos: p.photos.map(x => x + '.jpg') } : {}), title: p.type === 'find' ? findTitle(p) : p.type === 'car' ? 'Car' : p.name, fieldmap: 1 }, geometry })), ...trackLines()] }) };
}
async function backup() {
  const { all, text } = backupText();
  const name = `field-map-finds-${localNow().slice(0, 16).replace('T', '-').replace(':', '')}`;
  const tries = [new File([text], name + '.geojson', { type: 'application/geo+json' }), new File([text], name + '.json', { type: 'application/json' }), new File([text], name + '.txt', { type: 'text/plain' })];
  const file = navigator.canShare && tries.find(f => navigator.canShare({ files: [f] }));
  const ids = all.flatMap(i => i.photos || []);
  try {
    if (native) { if (!await ask('share', { name: name + '.geojson', text, photos: ids })) return; }
    else if (file) {
      const files = [file]; for (const id of ids) { const d = await getPhoto(id); if (d) files.push(new File([d], id + '.jpg', { type: 'image/jpeg' })); }
      const all = navigator.canShare({ files }); if (!all) toast('The photos could not be added to this export.');
      await navigator.share({ files: all ? files : [file] });
    }
    else { const a = el('a'); a.href = URL.createObjectURL(tries[0]); a.download = tries[0].name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
    store.set('backedUp', Object.fromEntries(all.map(i => [i.id, i.edited]))); drawMine();
  } catch (e) { if (e.name !== 'AbortError') toast('The backup did not go through. Try again.'); }
}
/* Reads this app's backups, and trails or points saved as GeoJSON by other map apps. */
const hash = s => { let a = 5381, b = 52711; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = (a * 33) ^ c; b = (b * 31) ^ c; } return (a >>> 0).toString(36) + (b >>> 0).toString(36); };
function readFinds(text) {
  let d; try { d = JSON.parse(text); } catch { throw new Error("That isn't a GeoJSON file."); }
  const fs = d && d.type === 'FeatureCollection' ? d.features : d && d.type === 'Feature' ? [d] : null;
  if (!Array.isArray(fs)) throw new Error("That isn't a GeoJSON file.");
  const good = c => Array.isArray(c) && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90, out = [];
  const str = (v, n) => v == null ? '' : String(v).slice(0, n), n0 = v => typeof v === 'number' && isFinite(v) ? v : null;
  for (const f of fs) {
    const g = f.geometry, p = f.properties || {}; if (!g) continue;
    const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : null;
    if (g.type === 'Point' ? !good(g.coordinates) : !lines || !lines.every(l => l.every(good))) continue;
    if (lines && !lines.some(l => l.some(c => distBear(l[0], c)[0] > 5))) continue; // a trail that never left the spot
    const own = p.fieldmap === 1 && p.id; if (own && p.type === 'line') continue; // drawn again from its points
    const m = /(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*,? (\d{4})/.exec(p.descr || '');
    const when = own ? str(p.when, 30) : m ? `${m[3]}-${pad('JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(m[2]) / 3 + 1)}-${pad(m[1])}` : '';
    out.push({ id: own ? str(p.id, 80) : 'x' + hash(JSON.stringify(g)), type: lines ? 'trail' : own && p.type === 'car' ? 'car' : own && p.type === 'mark' ? 'mark' : 'find', kind: own ? kindOf(p) : 'other', name: str(own ? p.name : p.title || p.name, 80), grams: own ? n0(p.grams) : null, depth: own ? n0(p.depth) : null,
      note: str(own ? p.note : p.descr || p.description, 2000), when, acc: own ? n0(p.acc) : null, edited: own && n0(p.edited) || 1, ...(own && Array.isArray(p.times) ? { times: p.times } : {}), ...(own && ['good', 'bad'].includes(p.mark) ? { mark: p.mark } : {}), ...(own && n0(p.made) ? { made: p.made } : {}), ...(own && p.line ? { line: str(p.line, 80) } : {}),
      ...(own && Array.isArray(p.photos) && p.photos.length ? { photos: p.photos.map(x => str(x, 80).replace(/\.jpg$/, '')) } : {}), geometry: { type: g.type, coordinates: g.coordinates } });
  }
  return out;
}
/* Exported photos are named after their id, so they find their own points again. */
const wanted = async () => { const ids = finds.flatMap(i => i.photos || []); if (!ids.length) return []; const have = new Set(await req((await openPhotos()).transaction('photos').objectStore('photos').getAllKeys())); return ids.filter(id => !have.has(id)); };
const missing = async () => (await wanted()).length;
async function addShots(files) {
  const want = files.length ? await wanted() : [], add = [];
  for (const f of files) { const id = want.find(w => f.name.includes(w)); if (id && f.size < 20e6) add.push([id, await f.arrayBuffer()]); }
  await putPhotos(add); return add.length;
}
$('ffile').addEventListener('change', async e => {
  const all = [...e.target.files], shots = all.filter(f => /\.jpe?g$/i.test(f.name)), f = all.find(f => !shots.includes(f)); e.target.value = ''; if (!all.length) return;
  try {
    if (!f) { const n = await addShots(shots); return toast(n ? `Added ${n} photo${n > 1 ? 's' : ''}.` : 'Those photos do not belong to any of your points.'); }
    if (f.size > 30e6) throw new Error('That file is too big to be finds or trails.');
    const got = readFinds(await f.text()), old = new Map(finds.map(i => [i.id, i]));
    const add = got.filter(i => !old.get(i.id)?.live && (!old.has(i.id) || old.get(i.id).edited < i.edited));
    if (!got.length) throw new Error('There are no points or trails in that file.');
    await putFinds(add); const shot = await addShots(shots); closeSheets();
    const miss = await missing(); if (miss) return toast(`${miss} photo${miss > 1 ? 's are' : ' is'} missing. Use Add from a file again and choose the photos too.`);
    if (!add.length && shot) return toast(`Added ${shot} photo${shot > 1 ? 's' : ''}.`);
    if (!add.length) return toast('Everything in that file is already here.');
    const b = new maplibregl.LngLatBounds(); for (const i of add) for (const c of i.geometry.type === 'Point' ? [i.geometry.coordinates] : i.geometry.coordinates.flat(i.geometry.type === 'MultiLineString' ? 1 : 0)) b.extend([c[0], c[1]]);
    setFollow(false); map.fitBounds(b, { padding: { top: 80, left: 40, right: 80, bottom: 150 }, maxZoom: 16 });
    const p = add.filter(i => i.type !== 'trail').length, t = add.length - p;
    toast('Added ' + [p && `${p} point${p > 1 ? 's' : ''}`, t && `${t} trail${t > 1 ? 's' : ''}`].filter(Boolean).join(' and ') + '.');
  } catch (x) { toast(x.message || 'That file could not be read.'); }
});

/* ---------- setup ---------- */
function showSetup(back) { $('setup').hidden = false; $('homescreen').hidden = !!native || !isIOS || standalone; $('cancel').hidden = !back; $('err').hidden = true; $('prog').hidden = true; $('pick').hidden = false; }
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

if ('serviceWorker' in navigator && navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => toast('A new version is ready. Close the app and open it again to use it.'));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
openDB().then(db => req(db.transaction('meta').objectStore('meta').get('current'))).then(cur => cur ? start(cur) : showSetup(false))
  .catch(e => { showSetup(false); $('err').textContent = 'The saved map could not be opened. ' + (e && e.message || ''); $('err').hidden = false; });
}
