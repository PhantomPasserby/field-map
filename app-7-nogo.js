'use strict';
/* Which ground is no-go, and when to sound the alert. The page uses this file, and so does the iPhone app while the
   page is asleep, so both always give the same answer. It has no access to the screen, the map or the phone. */
var NoGo = (() => {
  const RAD = Math.PI / 180, DAY = 864e5;
  const mLat = lat => 111133 - 560 * Math.cos(2 * lat * RAD), mLon = lat => 111413 * Math.cos(lat * RAD) - 94 * Math.cos(3 * lat * RAD); // metres in a degree
  const metres = (a, b) => { const p = (a[1] + b[1]) / 2; return Math.hypot((b[0] - a[0]) * mLon(p), (b[1] - a[1]) * mLat(p)); };

  /* ---------- areas ---------- */
  function box(ring) { let b = [180, 90, -180, -90]; for (const c of ring) b = [Math.min(b[0], c[0]), Math.min(b[1], c[1]), Math.max(b[2], c[0]), Math.max(b[3], c[1])]; return b; }
  /* Turns the map's layers into plain areas: { kind, title, b, rings }. */
  function areasOf(pack) {
    const out = [], names = [...new Set([...pack.keepout, 'park', 'alt'])].filter(s => pack.sources[s]);
    for (const s of names) for (const f of pack.sources[s].features) {
      const g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      for (const rings of polys) out.push({ kind: s === 'park' || s === 'alt' ? s : f.properties.kind, title: f.properties.title, b: box(rings[0]), rings });
    }
    return out;
  }
  function within(rings, lon, lat) {
    let hit = false;
    for (const r of rings) for (let i = 1; i < r.length; i++) {
      const [x1, y1] = r[i - 1], [x2, y2] = r[i];
      if ((y1 > lat) !== (y2 > lat) && lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1)) hit = !hit;
    }
    return hit;
  }
  const at = (areas, lon, lat) => areas.filter(a => lon >= a.b[0] && lon <= a.b[2] && lat >= a.b[1] && lat <= a.b[3] && within(a.rings, lon, lat));

  /* ---------- Section 40E permits ----------
     A block is one minute by one minute. Primary blocks are 5 by 5 minutes and numbered 72 to a row from the plan's
     north-west corner. Inside one, blocks run a to z without i, five to a row from the north-west. */
  const LETTERS = 'abcdefghjklmnopqrstuvwxyz';
  const PLANS = { Albany: [114, -32], 'Brunswick Bay': [120, -12], Broome: [120, -16], Carnarvon: [108, -24], Cloates: [108, -20], Darwin: [126, -12], Esperance: [120, -32], Eyre: [126, -32], 'Halls Creek': [126, -16], 'Hamersley Range': [114, -20], 'Houtman Abrolhos': [108, -28], Kalgoorlie: [120, -28], 'Lake Mackay': [126, -20], Meekatharra: [114, -24], 'Nullarbor Plain': [126, -28], 'Oakover River': [120, -20], Perth: [114, -28], 'Petermann Ranges': [126, -24], 'Rowley Shoals': [114, -16], Wiluna: [120, -24] };
  /* The block's west, south, east and north sides in whole minutes, so that neighbours share exactly the same line. */
  function minutes(plan, n, l) {
    const o = PLANS[plan], i = LETTERS.indexOf(l); if (!o || i < 0 || !(n >= 1 && n <= 3456)) return null;
    const w = o[0] * 60 + (n - 1) % 72 * 5 + i % 5, t = o[1] * 60 - Math.floor((n - 1) / 72) * 5 - Math.floor(i / 5);
    return [w, t - 1, w + 1, t];
  }
  function ring(plan, n, l) { const m = minutes(plan, n, l); if (!m) return null; const [w, s, e, t] = m.map(v => v / 60); return [[w, s], [e, s], [e, t], [w, t], [w, s]]; }
  /* Reads "1234 a b, 1235 f g h" into [[1234, 'a'], ...]. Returns null if any part of it makes no sense. */
  function readBlocks(text) {
    const out = [], seen = new Set(); let n = null, used = true;
    for (const w of text.toLowerCase().match(/\d+|[a-z]+|[^\sa-z\d,;.]+/g) || []) {
      if (/^\d+$/.test(w)) { if (!used) return null; n = +w; used = false; if (n < 1 || n > 3456) return null; continue; }
      if (n == null || /[^a-z]/.test(w)) return null;
      for (const l of w) { if (!LETTERS.includes(l)) return null; const k = n + l; if (!seen.has(k)) { seen.add(k); out.push([n, l]); } }
      used = true;
    }
    return used && out.length ? out : null;
  }
  const day = s => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : NaN; };
  const plus = (s, n) => { const d = new Date(day(s)); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime(); };
  /* From 21 days after issue, or the day the licence holder's statement came if sooner, until the expiry day begins.
     Whether the expiry day itself counts is not clear from the permit, so the alert is back on that day. */
  function dates(p) { const a = plus(p.issued, 21), b = day(p.heard); return { from: b >= day(p.issued) ? Math.min(a, b) : a, to: day(p.ends) }; }
  const blocksOn = p => p.blocks.filter(([n, l]) => !(p.off || []).includes(n + l));
  const covers = (p, lon, lat, t) => { const d = dates(p); return t >= d.from && t < d.to && blocksOn(p).some(([n, l]) => { const m = minutes(p.plan, n, l); return m && lon * 60 > m[0] && lon * 60 < m[2] && lat * 60 > m[1] && lat * 60 < m[3]; }); };
  /* The outside line of a permit. Sides shared by two blocks are left out. */
  function outline(p) {
    const side = new Map();
    for (const [n, l] of blocksOn(p)) { const [w, s, e, t] = minutes(p.plan, n, l); for (const q of [[w, s, e, s], [w, t, e, t], [w, s, w, t], [e, s, e, t]]) { const k = q.join(); side.has(k) ? side.delete(k) : side.set(k, q); } }
    return [...side.values()].map(q => [[q[0] / 60, q[1] / 60], [q[2] / 60, q[3] / 60]]);
  }

  /* ---------- what is allowed ----------
     rules: { on, ok: [title], permits: [permit] } */
  const key = a => a.kind + ' ' + a.title;
  const okay = (a, rules) => rules.ok.includes(key(a));
  const permit = (a, rules, lon, lat, t) => a.kind === 'live' ? rules.permits.find(p => p.lic === a.title && covers(p, lon, lat, t)) : null;
  /* The alert is for tenements, heritage places, parks and Aboriginal land. */
  const ALERT = ['live', 'heritage', 'park', 'alt'];
  const nogo = (areas, rules, lon, lat, t) => at(areas, lon, lat).filter(a => ALERT.includes(a.kind) && !okay(a, rules) && !permit(a, rules, lon, lat, t));

  /* ---------- the alert ---------- */
  const spell = t => t.replace('/', ', ');
  const words = a => a.kind === 'live' ? `in a live tenement, ${spell(a.title)}` : a.kind === 'heritage' ? 'in a heritage place' : `${a.kind === 'alt' ? 'on' : 'in'} ${a.title}`;
  /* Feed it every position while a trail records. It answers with what to say, or nothing. */
  function watcher() {
    let areas = [], bbox = null, rules = { on: false, ok: [], permits: [] }, last = null, state = new Map(), edge = null;
    const reset = () => { last = null; state = new Map(); edge = null; };
    return {
      setAreas(d) { areas = d.areas; bbox = d.bbox; reset(); return areas.length; },
      setRules(r) { rules = r; for (const k of [...state.keys()]) if (rules.ok.includes(k)) state.delete(k); },
      reset,
      step(t, lon, lat, acc) {
        if (!rules.on || !bbox || !(acc >= 0 && acc <= 50)) return null;
        if (last && t <= last.t) return null;
        const dt = last ? (t - last.t) / 1000 : 0, driving = last && dt < 30 && metres(last.c, [lon, lat]) / Math.max(dt, 1) > 6;
        last = { t, c: [lon, lat] };
        const now = [];
        if (lon < bbox[0] || lon > bbox[2] || lat < bbox[1] || lat > bbox[3]) { if (!edge) { edge = { said: false }; } if (!edge.said && !driving) { edge.said = true; return { title: 'You have left the map', body: 'There are no boundaries out here, so the alert cannot warn you.', say: 'You have left the map. The alert can not warn you out here.' }; } return null; }
        edge = null;
        for (const a of nogo(areas, rules, lon, lat, t)) {
          const k = key(a); let s = state.get(k);
          if (!s) state.set(k, s = { a, hits: 0, said: 0, at: 0 });
          if (s.seen !== t) s.hits++;
          s.seen = t;
        }
        for (const [k, s] of state) {
          if (s.seen !== t) { s.hits = 0; if (!s.said || t - s.seen > 60e3) state.delete(k); continue; } // on the line, positions jump in and out, so it is only over after a minute outside
          if (driving || s.hits < 2) continue; // one stray position is not a crossing
          if (!s.said || (s.said < 3 && t - s.at > 60e3)) { s.said++; s.at = t; now.push(s); }
        }
        if (!now.length) return null;
        const list = now.map(s => s.a).sort((a, b) => ALERT.indexOf(a.kind) - ALERT.indexOf(b.kind)), live = list[0].kind === 'live', said = [...new Set(list.map(words))].slice(0, 3);
        return { title: live ? 'You are in a live tenement' : list[0].kind === 'heritage' ? 'You are in a heritage place' : list[0].kind === 'alt' ? 'You are on Aboriginal land' : 'You are in a park or reserve', body: list.slice(0, 4).map(a => a.title).join(', '), say: `You are ${said.join(', and ')}.` };
      }
    };
  }
  return { areasOf, at, within, box, minutes, ring, readBlocks, dates, day, covers, outline, blocksOn, key, okay, permit, nogo, watcher, PLANS, metres };
})();
