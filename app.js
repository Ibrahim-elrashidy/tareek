/* طريقك — خريطة الميكروباص والأتوبيس والمترو + تسجيل المشاوير */
(() => {
  'use strict';

  const AR = '٠١٢٣٤٥٦٧٨٩';
  const ar = (s) => String(s).replace(/[0-9]/g, (d) => AR[+d]);
  const KY = 111.2; // km per degree of latitude
  const TRACE_KEY = 'mb_traces_v1';
  const DRAFT_KEY = 'mb_draft_v1';
  const CAIRO = { lat: 30.045, lon: 31.24 };

  const state = { rail: null, pick: 'origin', origin: null, dest: null, sel: 0, matches: [], data: null, metro: null, microOnly: false, metroOn: true, lines: null, lineMode: 'all', selLine: null };
  let map, userLayer, baseLayer, satLayer, locWatch, locFirst = true, netLayer, metroLayer, selLayer, altLayer, markerLayer, traceLayer, recLine;
  let rec = { active: false, watchId: null, pts: [], t0: 0, timer: null, line: null };

  const $ = (id) => document.getElementById(id);

  function km(a, b) {
    const kx = KY * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
    return Math.hypot((a.lat - b.lat) * KY, (a.lon - b.lon) * kx);
  }

  // Nearest point on a route shape, plus how far along the line it is (km).
  function nearestOnShape(pts, q) {
    const kx = KY * Math.cos((q.lat * Math.PI) / 180);
    let best = { dist: Infinity, pos: 0, lat: pts[0][0], lon: pts[0][1] };
    let cum = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = (pts[i][1] - q.lon) * kx;
      const ay = (pts[i][0] - q.lat) * KY;
      const bx = (pts[i + 1][1] - q.lon) * kx;
      const by = (pts[i + 1][0] - q.lat) * KY;
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      let t = l2 ? -(ax * dx + ay * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(ax + dx * t, ay + dy * t);
      const seg = Math.hypot((pts[i + 1][0] - pts[i][0]) * KY, (pts[i + 1][1] - pts[i][1]) * kx);
      if (d < best.dist) {
        best = {
          dist: d,
          pos: cum + seg * t,
          lat: pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t,
          lon: pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t,
        };
      }
      cum += seg;
    }
    return best;
  }

  function nearestStopName(route, p, maxKm) {
    let best = null;
    let bd = maxKm;
    for (const si of route.st) {
      const s = state.data.stops[si];
      if (!s) continue;
      const d = km({ lat: s[2], lon: s[3] }, p);
      if (d < bd) { bd = d; best = s[0]; }
    }
    return best;
  }

  function fmtWalk(k) {
    const m = Math.max(50, Math.round((k * 1000) / 50) * 50);
    if (m < 1000) return ar(m) + ' م مشي';
    return ar((m / 1000).toFixed(1)) + ' كم مشي';
  }
  const fmtKm = (k) => ar(k.toFixed(1)) + ' كم';

  function modeName(ag) {
    const m = state.data.meta.modes[ag];
    return (m && m.ar) || ag;
  }

  /* ---------- two paths for the same line (route variants) ---------- */
  // Two recorded traces are variants of one line when they carry the same line name and vehicle.
  function traceKey(t) {
    const nm = String(t.line || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!nm) return null;
    return nm + '|' + String(t.vehicle || '').trim();
  }
  function allTraces() { return loadTraces().concat(state.community || []); }

  // Samples points along the rider's part of a path (from board to drop-off).
  function samplePart(pts, p0, p1) {
    const out = [];
    let cum = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const seg = km({ lat: pts[i][0], lon: pts[i][1] }, { lat: pts[i + 1][0], lon: pts[i + 1][1] });
      const n = Math.max(1, Math.ceil(seg / 0.1));
      for (let k = 0; k < n; k++) {
        const pos = cum + (seg * k) / n;
        if (pos >= p0 && pos <= p1) {
          const f = k / n;
          out.push({ lat: pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, lon: pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f });
        }
      }
      cum += seg;
    }
    return out;
  }

  // Keeps one result per line. If the rider's part of the trip differs between
  // the variants it adds a note and keeps the other path for drawing; if the
  // part is shared by all variants the rider is told nothing about it.
  function mergeVariants(out) {
    const SAME_M = 0.15; // km: within 150 m counts as the same road
    const groups = new Map();
    for (const m of out) {
      if (!m.traceKey) continue;
      if (!groups.has(m.traceKey)) groups.set(m.traceKey, []);
      groups.get(m.traceKey).push(m);
    }
    const drop = new Set();
    for (const [key, list] of groups) {
      list.sort((x, y) => x.score - y.score);
      const main = list[0];
      const others = allTraces().filter((t) => t !== main.trace && traceKey(t) === key && t.pts && t.pts.length > 1);
      const alts = [];
      for (const t of others) {
        const pts = t.pts.map((p) => [p[0], p[1]]);
        const bo = nearestOnShape(pts, { lat: main.bo.lat, lon: main.bo.lon });
        const bd = nearestOnShape(pts, { lat: main.bd.lat, lon: main.bd.lon });
        const off = bo.dist > SAME_M * 3 || bd.dist > SAME_M * 3; // other path does not pass the rider's stop
        if (!off && bo.pos >= bd.pos) continue; // other path runs the other way
        if (off) { alts.push({ pts, from: t.from, to: t.to }); continue; }
        const part = samplePart(main.pts, main.bo.pos, main.bd.pos);
        let far = 0;
        for (const q of part) if (nearestOnShape(pts, q).dist > SAME_M) far++;
        if (far / Math.max(1, part.length) > 0.1) alts.push({ pts, from: t.from, to: t.to });
      }
      if (alts.length) { main.variants = alts; main.diverge = true; }
      list.slice(1).forEach((x) => drop.add(x));
    }
    for (let i = out.length - 1; i >= 0; i--) if (drop.has(out[i])) out.splice(i, 1);
  }

  function runMatch() {
    const { origin, dest } = state;
    if (!origin || !dest) { state.matches = []; drawMatches(); renderResults(); return; }
    const out = [];
    for (const r of state.data.routes) {
      if (!r.pts || r.pts.length < 2) continue;
      if (state.microOnly && r.ag !== 'P_O_14') continue;
      const bo = nearestOnShape(r.pts, origin);
      const bd = nearestOnShape(r.pts, dest);
      if (bo.pos >= bd.pos) continue;
      if (bo.dist > 1.2 || bd.dist > 1.2) continue;
      const rideKm = bd.pos - bo.pos;
      if (rideKm < 0.3) continue;
      out.push({
        r, pts: r.pts, bo, bd, rideKm,
        boardStop: nearestStopName(r, { lat: bo.lat, lon: bo.lon }, 0.4),
        dropStop: nearestStopName(r, { lat: bd.lat, lon: bd.lon }, 0.4),
        score: bo.dist + bd.dist + rideKm * 0.12,
      });
    }
    for (const t of loadTraces().concat(state.community || [])) {
      if (!t.pts || t.pts.length < 2) continue;
      if (state.microOnly && t.vehicle !== 'ميكروباص') continue;
      const pts = t.pts.map((p) => [p[0], p[1]]);
      const bo = nearestOnShape(pts, origin);
      const bd = nearestOnShape(pts, dest);
      if (bo.pos >= bd.pos || bo.dist > 1.2 || bd.dist > 1.2) continue;
      const rideKm = bd.pos - bo.pos;
      if (rideKm < 0.3) continue;
      out.push({
        r: { na: t.line || 'مسار مسجّل', ag: 'user', ha: (t.from || '؟') + ' ← ' + (t.to || '؟') },
        trace: t, traceKey: traceKey(t),
        label: (t.community ? 'مسار من مستخدم' : 'مسجّل من تسجيلك') + (t.vehicle ? ' · ' + t.vehicle : ''),
        pts, bo, bd, rideKm,
        boardStop: t.from || null, dropStop: t.to || null,
        score: bo.dist + bd.dist + rideKm * 0.12 - 0.5,
      });
    }
    mergeVariants(out);
    if (!state.microOnly) for (const rm of railMatch(origin, dest)) out.push(rm);
    if (state.metro && state.metroOn) {
      for (const ln of state.metro.lines) {
        const so = nearestStation(ln, origin);
        const sd = nearestStation(ln, dest);
        if (!so || !sd) continue;
        if (so.st.name === sd.st.name) continue;
        if (so.dist > 1.2 || sd.dist > 1.2) continue;
        const lo = Math.min(so.st.pos, sd.st.pos);
        const hi = Math.max(so.st.pos, sd.st.pos);
        const rideKm = hi - lo;
        if (rideKm < 0.4) continue;
        const stops = ln.stations.filter((x) => x.pos >= lo && x.pos <= hi).length;
        out.push({
          metro: true, line: ln, pts: ln.pts, rideKm, stops,
          bo: { dist: so.dist, lat: so.st.lat, lon: so.st.lon, name: so.st.name },
          bd: { dist: sd.dist, lat: sd.st.lat, lon: sd.st.lon, name: sd.st.name },
          score: so.dist + sd.dist + rideKm * 0.08,
        });
      }
    }
    out.sort((a, b) => a.score - b.score);
    state.matches = out.slice(0, 12);
    state.sel = 0;
    drawMatches();
    renderResults();
  }

  /* ---------- railway (OSM tracks + stations, shortest path along the track) ---------- */
  function buildRail() {
    const R = state.rail;
    if (!R || R.g) return;
    const idx = new Map(); const nodes = []; const adj = [];
    const id = (p) => { const k = p[0] + ',' + p[1]; let i = idx.get(k); if (i === undefined) { i = nodes.length; idx.set(k, i); nodes.push(p); adj.push([]); } return i; };
    for (const w of R.ways) {
      for (let i = 1; i < w.length; i++) {
        const a = id(w[i - 1]); const b = id(w[i]);
        const d = km({ lat: w[i - 1][0], lon: w[i - 1][1] }, { lat: w[i][0], lon: w[i][1] });
        adj[a].push([b, d]); adj[b].push([a, d]);
      }
    }
    R.g = { nodes, adj };
    R.snap = R.stations.map((s) => { const v = idx.get(s[3] + ',' + s[4]); return v === undefined ? -1 : v; });
  }

  function railPath(src, dst) {
    const { nodes, adj } = state.rail.g;
    const dist = new Float64Array(nodes.length).fill(Infinity); const prev = new Int32Array(nodes.length).fill(-1);
    const done = new Uint8Array(nodes.length);
    dist[src] = 0;
    const heap = [[0, src]];
    const push = (x) => { heap.push(x); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const t = heap[0]; const l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let m = i; const a2 = 2 * i + 1; const b2 = a2 + 1; if (a2 < heap.length && heap[a2][0] < heap[m][0]) m = a2; if (b2 < heap.length && heap[b2][0] < heap[m][0]) m = b2; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return t; };
    while (heap.length) {
      const [d, u] = pop();
      if (done[u]) continue; done[u] = 1;
      if (u === dst) break;
      for (const [v, w] of adj[u]) if (d + w < dist[v]) { dist[v] = d + w; prev[v] = u; push([dist[v], v]); }
    }
    if (!isFinite(dist[dst])) return null;
    const pts = []; for (let u = dst; u !== -1; u = prev[u]) pts.push(nodes[u]);
    return { pts: pts.reverse(), km: dist[dst] };
  }

  function railMatch(origin, dest) {
    const R = state.rail;
    if (!R) return [];
    buildRail();
    const near = (q) => R.stations.map((s, i) => ({ i, d: km(q, { lat: s[1], lon: s[2] }) })).filter((x) => x.d < 4 && R.snap[x.i] >= 0).sort((x, y) => x.d - y.d).slice(0, 3);
    const out = [];
    let best = null;
    for (const o of near(origin)) {
      for (const d of near(dest)) {
        if (o.i === d.i) continue;
        const p = railPath(R.snap[o.i], R.snap[d.i]);
        if (!p || p.km < 2) continue;
        const sc = o.d + d.d + p.km * 0.05;
        if (!best || sc < best.score) {
          const so = R.stations[o.i]; const sd = R.stations[d.i];
          const stops = R.stations.filter((s) => nearestOnShape(p.pts, { lat: s[1], lon: s[2] }).dist < 0.4).length;
          best = {
            metro: true, line: { na: 'قطر (السكة الحديد)', mode: 'قطر', color: '#8b5a2b', rail: true },
            pts: p.pts, rideKm: p.km, stops,
            bo: { dist: o.d, lat: so[1], lon: so[2], name: so[0] }, bd: { dist: d.d, lat: sd[1], lon: sd[2], name: sd[0] },
            score: sc,
          };
        }
      }
    }
    if (best) out.push(best);
    return out;
  }

  function drawMatches() {
    if (selLayer) selLayer.clearLayers();
    if (altLayer) altLayer.clearLayers();
    if (markerLayer) markerLayer.clearLayers();
    if (!state.origin) return;
    state.matches.forEach((m, i) => {
      const latlngs = m.pts.map((p) => [p[0], p[1]]);
      if (m.metro) {
        L.polyline(latlngs, { color: m.line.color, weight: i === state.sel ? 7 : 5, opacity: i === state.sel ? 1 : 0.5 }).addTo(i === state.sel ? selLayer : altLayer);
        if (i !== state.sel) return;
        L.polyline([[state.origin.lat, state.origin.lon], [m.bo.lat, m.bo.lon]], { color: '#251f21', weight: 2, dashArray: '6 5' }).addTo(selLayer);
        if (state.dest) L.polyline([[m.bd.lat, m.bd.lon], [state.dest.lat, state.dest.lon]], { color: '#251f21', weight: 2, dashArray: '6 5' }).addTo(selLayer);
        L.circleMarker([m.bo.lat, m.bo.lon], { radius: 7, color: m.line.color, weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(selLayer).bindTooltip('محطة الركوب');
        L.circleMarker([m.bd.lat, m.bd.lon], { radius: 7, color: m.line.color, weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(selLayer).bindTooltip('محطة النزول');
        return;
      }
      if (i === state.sel) {
        L.polyline(latlngs, { color: '#4f8f7f', weight: 5, opacity: 0.95 }).addTo(selLayer);
        (m.variants || []).forEach((v) => L.polyline(v.pts, { color: '#e0952f', weight: 4, opacity: 0.9, dashArray: '2 8' }).addTo(selLayer));
        L.polyline([[state.origin.lat, state.origin.lon], [m.bo.lat, m.bo.lon]], { color: '#251f21', weight: 2, dashArray: '6 5' }).addTo(selLayer);
        if (state.dest) L.polyline([[m.bd.lat, m.bd.lon], [state.dest.lat, state.dest.lon]], { color: '#251f21', weight: 2, dashArray: '6 5' }).addTo(selLayer);
        L.circleMarker([m.bo.lat, m.bo.lon], { radius: 7, color: '#4f8f7f', weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(selLayer).bindTooltip('ركوب');
        L.circleMarker([m.bd.lat, m.bd.lon], { radius: 7, color: '#d94a4a', weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(selLayer).bindTooltip('نزول');
      } else {
        L.polyline(latlngs, { color: '#9ec4b8', weight: 3.5, opacity: 0.85 }).addTo(altLayer);
      }
    });
  }

  function renderResults() {
    const box = $('results');
    if (!state.origin || !state.dest) {
      box.innerHTML = '<p class="muted small">حدد مكان البداية ومكان النزول على الخريطة عشان نشوف الخطوط.</p>';
      return;
    }
    if (!state.matches.length) {
      box.innerHTML = '<p class="muted small">مفيش خط بيعدي على بُعد أقل من كيلو ونص من النقطتين في نفس الاتجاه. جرّب نقاط أقرب لخط رئيسي.</p>';
      return;
    }
    box.innerHTML = state.matches.map((m, i) => (m.metro ? `
      <article class="result${i === state.sel ? ' sel' : ''}" data-i="${i}">
        <h3>${ar(i + 1)}. ${m.line.na} <span class="mode">${m.line.mode || 'مترو'}</span></h3>
        <dl class="facts">
          <dt>تركب من</dt><dd>محطة ${m.bo.name}، ${fmtWalk(m.bo.dist)}</dd>
          <dt>تنزل عند</dt><dd>محطة ${m.bd.name}، ${fmtWalk(m.bd.dist)}</dd>
          <dt>عدد المحطات</dt><dd>${ar(m.stops)}</dd>
          <dt>مشوار ${m.line.mode || 'المترو'}</dt><dd>${fmtKm(m.rideKm)}</dd>
          ${m.line.rail ? '<dt>المواعيد</dt><dd><a href="https://www.enr.gov.eg/En/TrainSchedule.aspx" target="_blank" rel="noopener">جدول القطارات على موقع السكة الحديد</a></dd>' : ''}
        </dl>
      </article>` : `
      <article class="result${i === state.sel ? ' sel' : ''}" data-i="${i}">
        <h3>${ar(i + 1)}. ${m.r.na} <span class="mode">${m.label || modeName(m.r.ag)}</span></h3>
        <dl class="facts">
          <dt>الاتجاه</dt><dd>${m.r.ha || m.r.hs || ''}</dd>
          <dt>تركب من</dt><dd>${(m.boardStop || 'أقرب نقطة على الخط')}، ${fmtWalk(m.bo.dist)}</dd>
          <dt>تنزل عند</dt><dd>${(m.dropStop || 'أقرب نقطة على الخط')}، ${fmtWalk(m.bd.dist)}</dd>
          <dt>مشوار العربية</dt><dd>${fmtKm(m.rideKm)}</dd>
        </dl>${m.diverge ? '<p class="variant-note">⚠️ السواق ممكن يمشي من طريقين مختلفين في الجزء بتاعك من الخط، والطريق التاني متعلّم بخط متقطع على الخريطة.</p>' : ''}
      </article>`)).join('');
    box.querySelectorAll('.result').forEach((el) => {
      el.addEventListener('click', () => {
        state.sel = +el.dataset.i;
        drawMatches();
        renderResults();
        const m = state.matches[state.sel];
        if (m) map.fitBounds(L.latLngBounds(m.pts.map((p) => [p[0], p[1]])), { padding: [24, 24] });
      });
    });
  }

  /* ---------- place search (Photon / OpenStreetMap data), sets the active start or drop-off ---------- */
  let searchLayer;
  async function searchPlaces(q) {
    const c = map.getCenter();
    const url = 'https://photon.komoot.io/api/?limit=10&lat=' + c.lat.toFixed(3) + '&lon=' + c.lng.toFixed(3) +
      '&bbox=24.6,21.9,36.9,31.8&q=' + encodeURIComponent(q);
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch(url, { signal: ctl.signal });
    clearTimeout(to);
    const j = await r.json();
    return (j.features || []).filter((f) => !f.properties.countrycode || f.properties.countrycode === 'EG').slice(0, 6).map((f) => {
      const p = f.properties;
      const name = p.name || p.street || p.district || p.city || '';
      const sub = [p.street && p.street !== name ? p.street : '', p.district, p.city || p.state].filter(Boolean).join('، ');
      return { name, sub, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] };
    }).filter((x) => x.name).sort((x, y) => (/[\u0600-\u06FF]/.test(y.name) ? 1 : 0) - (/[\u0600-\u06FF]/.test(x.name) ? 1 : 0));
  }

  async function doSearch(q) {
    const box = $('searchRes');
    q = q.trim();
    if (q.length < 2) { box.innerHTML = ''; return; }
    if (!navigator.onLine) { box.innerHTML = '<p class="muted small">محتاج إنترنت عشان البحث بالاسم. تقدر تدوس على الخريطة.</p>'; return; }
    box.innerHTML = '<p class="muted small">بندور…</p>';
    try {
      const res = await searchPlaces(q);
      if (!res.length) { box.innerHTML = '<p class="muted small">مالقيتش المكان ده. جرّب اسم تاني أو دوس على الخريطة.</p>'; return; }
      box.innerHTML = res.map((x, i) => `<button type="button" class="place" data-i="${i}"><b>${esc(x.name)}</b>${x.sub ? '<small>' + esc(x.sub) + '</small>' : ''}</button>`).join('');
      box.querySelectorAll('.place').forEach((el) => el.addEventListener('click', () => {
        const x = res[+el.dataset.i];
        const kind = state.pick;
        map.setView([x.lat, x.lon], Math.max(map.getZoom(), 15));
        setPoint(kind, { lat: x.lat, lng: x.lon });
        box.innerHTML = '<p class="muted small">تم تحديد ' + (kind === 'origin' ? 'البداية' : 'النزول') + ': ' + esc(x.name) + '</p>';
      }));
    } catch (e) {
      box.innerHTML = '<p class="muted small">البحث مش شغال دلوقتي. دوس على الخريطة بدل كده.</p>';
    }
  }

  /* ---------- start / drop-off pins: drawn at once, draggable ---------- */
  let pinLayer;
  const pinMk = {};
  function pinIcon(kind) {
    return L.divIcon({ className: 'pin-wrap', html: '<span class="pin ' + kind + '"><i>' + (kind === 'origin' ? 'من' : 'إلى') + '</i></span>', iconSize: [34, 44], iconAnchor: [17, 42] });
  }
  function renderPins() {
    if (!pinLayer) pinLayer = L.layerGroup().addTo(map);
    ['origin', 'dest'].forEach((kind) => {
      const p = kind === 'origin' ? state.origin : state.dest;
      if (!p) { if (pinMk[kind]) { pinLayer.removeLayer(pinMk[kind]); pinMk[kind] = null; } return; }
      if (!pinMk[kind]) {
        const mk = L.marker([p.lat, p.lon], { draggable: true, icon: pinIcon(kind), zIndexOffset: 1000 }).addTo(pinLayer);
        mk.on('dragend', () => {
          const ll = mk.getLatLng();
          state[kind] = { lat: ll.lat, lon: ll.lng };
          runMatch();
        });
        pinMk[kind] = mk;
      } else {
        pinMk[kind].setLatLng([p.lat, p.lon]);
      }
    });
  }

  function setPoint(kind, latlng) {
    const p = { lat: latlng.lat, lon: latlng.lng };
    if (kind === 'origin') { state.origin = p; state.pick = 'dest'; }
    else { state.dest = p; state.pick = 'origin'; }
    $('pickOrigin').classList.toggle('active', state.pick === 'origin');
    $('pickDest').classList.toggle('active', state.pick === 'dest');
    $('hint').classList.add('hide');
    renderPins();
    runMatch();
  }

  function setupMap() {
    map = L.map('map', { preferCanvas: true, zoomControl: false, attributionControl: true })
      .setView([CAIRO.lat, CAIRO.lon], 11);
    // Tile source is swappable without a rebuild: set localStorage mb_tiles
    // (e.g. a MapTiler/Stadia keyed URL) to change the basemap.
    const TILE_URL = localStorage.getItem('mb_tiles') || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    baseLayer = L.tileLayer(TILE_URL, {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    satLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
      attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
    });
    map.attributionControl.addAttribution('الخطوط: <a href="https://data.transportforcairo.com/catalogue/#/document/88" target="_blank" rel="noopener">Transport for Cairo</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>');
    L.control.zoom({ position: 'topleft' }).addTo(map);
    netLayer = L.layerGroup().addTo(map);
    metroLayer = L.layerGroup().addTo(map);
    altLayer = L.layerGroup().addTo(map);
    selLayer = L.layerGroup().addTo(map);
    markerLayer = L.layerGroup().addTo(map);
    traceLayer = L.layerGroup().addTo(map);
    map.createPane('userPane').style.zIndex = 650;
    userLayer = L.layerGroup().addTo(map);
    map.on('click', (e) => { if (draw.on) addWaypoint(e.latlng); else setPoint(state.pick, e.latlng); });
  }

  // Metro lines (OSM route geometry) drawn on top of the bus network.
  function drawMetro() {
    if (!metroLayer || !state.metro) return;
    metroLayer.clearLayers();
    stationPts = [];
    if (!state.metroOn) { if (labelLayer) labelLayer.clearLayers(); return; }
    for (const ln of state.metro.lines) {
      L.polyline(ln.pts.map((p) => [p[0], p[1]]), {
        color: ln.color, weight: ln.approx ? 4 : 5, opacity: 0.92, lineCap: 'round',
        dashArray: ln.approx ? '10 7' : null,
      }).addTo(metroLayer).bindTooltip(ln.na + (ln.approx ? ' — تقريبي' : ' — ' + (ln.mode || 'مترو')), { sticky: true });
      for (const st of ln.stations) {
        L.circleMarker([st.lat, st.lon], { radius: 3.2, color: ln.color, weight: 2, fillColor: '#fff', fillOpacity: 1 })
          .addTo(metroLayer).bindTooltip(st.name);
        stationPts.push({ name: st.name, lat: st.lat, lon: st.lon, prio: ln.mode === 'مترو' ? 0 : 1 });
      }
    }
    updateStationLabels();
  }

  /* Station names written on the map (touch screens have no hover). Names that would overlap are skipped. */
  let stationPts = [];
  let labelLayer;
  const shortName = (n) => String(n).replace(/^محطة (مترو )?/, '').replace(/^مترو /, '');
  function updateStationLabels() {
    if (!map) return;
    if (!labelLayer) labelLayer = L.layerGroup().addTo(map);
    labelLayer.clearLayers();
    if (!state.metroOn || map.getZoom() < 12) return;
    const taken = [];
    const seen = [];
    const size = map.getSize();
    const list = stationPts.slice().sort((x, y) => x.prio - y.prio);
    for (const s of list) {
      const p = map.latLngToContainerPoint([s.lat, s.lon]);
      if (p.x < -20 || p.y < -20 || p.x > size.x + 20 || p.y > size.y + 20) continue;
      if (seen.some((q) => Math.abs(q.x - p.x) < 8 && Math.abs(q.y - p.y) < 8)) continue; // interchange: one label
      seen.push(p);
      const name = shortName(s.name);
      const w = name.length * 6.5 + 10;
      const box = { x1: p.x + 6, x2: p.x + 6 + w, y1: p.y - 8, y2: p.y + 8 };
      if (taken.some((b) => box.x1 < b.x2 && box.x2 > b.x1 && box.y1 < b.y2 && box.y2 > b.y1)) continue;
      taken.push(box);
      L.marker([s.lat, s.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'st-label', html: '<span>' + esc(name) + '</span>', iconSize: [0, 0] }) }).addTo(labelLayer);
    }
  }

  function nearestStation(ln, q) {
    let best = null;
    for (const st of ln.stations) {
      const d = km(q, { lat: st.lat, lon: st.lon });
      if (!best || d < best.dist) best = { st, dist: d };
    }
    return best;
  }

  function drawNetwork() {
    const all = [];
    for (const r of state.data.routes) {
      if (!r.pts || r.pts.length < 2) continue;
      all.push(L.polyline(r.pts.map((p) => [p[0], p[1]]), { color: '#c9bdb6', weight: 1.2, opacity: 0.5, interactive: false }));
    }
    L.layerGroup(all).addTo(netLayer);
  }

  /* ---------- trace recorder ---------- */

  function loadTraces() {
    try { return JSON.parse(localStorage.getItem(TRACE_KEY) || '[]'); } catch { return []; }
  }
  function saveTraces(list) { localStorage.setItem(TRACE_KEY, JSON.stringify(list)); }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function traceStats(t) {
    let dist = 0;
    for (let i = 1; i < t.pts.length; i++) {
      if (t.pts[i][4]) continue;
      dist += km({ lat: t.pts[i][0], lon: t.pts[i][1] }, { lat: t.pts[i - 1][0], lon: t.pts[i - 1][1] });
    }
    const dur = t.pts.length > 1 ? (t.pts[t.pts.length - 1][2] - t.pts[0][2]) / 1000 : 0;
    return { dist, dur };
  }

  function renderTraces() {
    const list = loadTraces();
    $('traceCount').textContent = ar(list.length);
    $('exportAll').hidden = list.length === 0;
    const box = $('traces');
    if (!list.length) { box.innerHTML = '<p class="muted small">لسه مفيش مشاوير مسجلة.</p>'; return; }
    box.innerHTML = list.slice().reverse().map((t) => {
      const s = traceStats(t);
      const d = new Date(t.pts[0][2]);
      const when = `${ar(d.getDate())}/${ar(d.getMonth() + 1)} ${ar(String(d.getHours()).padStart(2, '0'))}:${ar(String(d.getMinutes()).padStart(2, '0'))}`;
      return `<div class="trace" data-id="${t.id}">
        <div><b>${when}${t.vehicle ? ' · ' + t.vehicle : ''}${t.line ? ' · ' + esc(t.line) : ''}</b>${(t.from || t.to) ? '<small class="meta">' + esc(t.from || '؟') + ' ← ' + esc(t.to || 'مش محدد') + (t.partial ? ' (جزء من مشوار)' : '') + '</small>' : ''}<small>${fmtKm(s.dist)} · ${ar(Math.round(s.dur / 60))} دقيقة · ${ar(t.pts.length)} نقطة</small></div>
        <div class="acts"><button data-act="up" title="بيبعت المسار مبسّطًا للمراجعة"${t.uploaded ? ' disabled' : ''}>${t.uploaded ? 'تم الرفع ✓' : (t.unconfirmed ? 'اتبعت؟ ارفع تاني' : 'رفع')}</button><button data-act="show">عرض</button><button data-act="del">حذف</button></div>
      </div>`;
    }).join('');
    box.querySelectorAll('.trace').forEach((el) => {
      const id = el.dataset.id;
      el.querySelector('[data-act="up"]').addEventListener('click', () => uploadTrace(id));
      el.querySelector('[data-act="show"]').addEventListener('click', () => showTrace(id));
      el.querySelector('[data-act="del"]').addEventListener('click', () => {
        saveTraces(loadTraces().filter((t) => t.id !== id));
        renderTraces();
        traceLayer.clearLayers();
      });
    });
  }

  // Simplify (Douglas-Peucker, ~15 m) and round, so an upload stays small.
  function simplify(pts, tolKm) {
    if (pts.length < 3) return pts;
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [s, e] = stack.pop();
      let md = 0; let mi = -1;
      for (let i = s + 1; i < e; i++) {
        const d = distSeg(pts[i], pts[s], pts[e]);
        if (d > md) { md = d; mi = i; }
      }
      if (md > tolKm && mi > 0) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
    }
    return pts.filter((_, i) => keep[i]);
  }
  function distSeg(p, a2, b2) {
    const kx = KY * Math.cos((p[0] * Math.PI) / 180);
    const ax = (a2[1] - p[1]) * kx; const ay = (a2[0] - p[0]) * KY;
    const bx = (b2[1] - p[1]) * kx; const by = (b2[0] - p[0]) * KY;
    const dx = bx - ax; const dy = by - ay; const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    return Math.hypot(ax + dx * t, ay + dy * t);
  }

  const FORM_KEY = '3123d4be-5a2c-439e-acf2-160bef0c5e05';
  async function uploadTrace(id) {
    const list = loadTraces();
    const t = list.find((x) => x.id === id);
    if (!t) return;
    if (!navigator.onLine) { recMsg('مفيش إنترنت دلوقتي. جرّب تاني لما يرجع.'); return; }
    const pts = simplify(t.pts, 0.015).map((p) => [+p[1].toFixed(5), +p[0].toFixed(5)]);
    const payload = JSON.stringify({ v: 1, vehicle: t.vehicle || '', line: t.line || '', from: t.from || '', to: t.to || '', partial: !!t.partial, trip: t.tripId || '', drawn: !!t.drawn, t: new Date(t.pts[0][2]).toISOString().slice(0, 10), c: pts });
    recMsg('بنرفع…');
    try {
      const r = await fetch('https://api.web3forms.com/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ access_key: FORM_KEY, subject: 'TAREEK-TRACE', from_name: 'Tareek app', message: payload, botcheck: '' }),
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.message || 'fail');
      t.uploaded = true; delete t.unconfirmed;
      saveTraces(list);
      renderTraces();
      recMsg('تم الرفع ✓ شكرًا، المسار هيتراجع ويتضاف للتطبيق.');
    } catch (e) {
      // Some networks block the CORS preflight; send as a plain form post instead.
      try {
        await fetch('https://api.web3forms.com/submit', { method: 'POST', mode: 'no-cors', body: new URLSearchParams({ access_key: FORM_KEY, subject: 'TAREEK-TRACE', from_name: 'Tareek app', message: payload, botcheck: '' }) });
        // no-cors hides the response, so we cannot know it arrived: keep it retryable and say so
        t.unconfirmed = true;
        saveTraces(list);
        renderTraces();
        recMsg('اتبعت بس معرفناش نتأكد إنه وصل. لو مش متأكد دوس «رفع» تاني (مفيش مشكلة لو اتبعت مرتين).');
      } catch (e2) {
        recMsg('الرفع ماتمش. جرّب تاني بعد شوية.');
      }
    }
  }

  function showTrace(id) {
    const t = loadTraces().find((x) => x.id === id);
    if (!t) return;
    traceLayer.clearLayers();
    const line = L.polyline(t.pts.map((p) => [p[0], p[1]]), { color: '#2f6f8f', weight: 4 }).addTo(traceLayer);
    map.fitBounds(line.getBounds(), { padding: [30, 30] });
  }

  /* ---------- draw a line by tapping points; segments snap to roads ---------- */
  const ROUTER = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/';
  const draw = { on: false, wps: [], segs: [], markers: [], line: null, layer: null };
  const dmsg = (t) => { $('dMsg').textContent = t; };

  async function snapSegment(a, b) {
    const straight = [[a.lat, a.lng], [b.lat, b.lng]];
    if (!$('dSnap').checked || !navigator.onLine) return { pts: straight, snapped: false };
    try {
      const url = ROUTER + a.lng.toFixed(6) + ',' + a.lat.toFixed(6) + ';' + b.lng.toFixed(6) + ',' + b.lat.toFixed(6) + '?overview=full&geometries=geojson';
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch(url, { signal: ctl.signal });
      clearTimeout(to);
      const j = await r.json();
      if (j.code !== 'Ok' || !j.routes || !j.routes[0]) throw new Error('no route');
      return { pts: j.routes[0].geometry.coordinates.map((c) => [c[1], c[0]]), snapped: true };
    } catch (e) {
      return { pts: straight, snapped: false };
    }
  }

  function drawStats() {
    let d = 0;
    const all = draw.segs.flatMap((s) => (s ? s.pts : []));
    for (let i = 1; i < all.length; i++) d += km({ lat: all[i][0], lon: all[i][1] }, { lat: all[i - 1][0], lon: all[i - 1][1] });
    $('dPts').textContent = ar(draw.wps.length);
    $('dDist').textContent = fmtKm(d);
  }

  function redrawDraw() {
    const all = [];
    draw.segs.forEach((s) => { if (s) all.push(...s.pts); });
    if (draw.line) draw.line.setLatLngs(all);
    drawStats();
  }

  async function fixSeg(i) { // segment i joins waypoint i and i+1
    if (i < 0 || i >= draw.wps.length - 1) return;
    const seg = await snapSegment(draw.wps[i], draw.wps[i + 1]);
    if (!draw.on) return;
    draw.segs[i] = seg;
    if (!seg.snapped && $('dSnap').checked) dmsg('معرفتش أوصّل الجزء ده على طريق (مفيش إنترنت أو طريق مش معروف)، رسمته خط مستقيم. تقدر تمسح النقطة وتجرب تاني.');
    else dmsg('');
    redrawDraw();
  }

  function addWaypoint(latlng) {
    const idx = draw.wps.length;
    draw.wps.push({ lat: latlng.lat, lng: latlng.lng });
    const mk = L.marker(latlng, {
      draggable: true,
      icon: L.divIcon({ className: 'wp', html: '<span>' + ar(idx + 1) + '</span>', iconSize: [30, 30] }),
    }).addTo(draw.layer);
    mk.on('dragend', () => {
      const i = draw.markers.indexOf(mk);
      const ll = mk.getLatLng();
      draw.wps[i] = { lat: ll.lat, lng: ll.lng };
      fixSeg(i - 1); fixSeg(i);
    });
    draw.markers.push(mk);
    draw.segs.push(null);
    if (idx > 0) fixSeg(idx - 1);
    drawStats();
  }

  function undoWaypoint() {
    if (!draw.wps.length) return;
    draw.wps.pop();
    draw.layer.removeLayer(draw.markers.pop());
    draw.segs.pop();
    if (draw.segs.length) draw.segs[draw.segs.length - 1] = null;
    redrawDraw();
  }

  function startDraw() {
    draw.on = true;
    draw.wps = []; draw.segs = []; draw.markers = [];
    if (!draw.layer) draw.layer = L.layerGroup().addTo(map);
    draw.layer.clearLayers();
    draw.line = L.polyline([], { color: '#7a3fb0', weight: 5, opacity: 0.9 }).addTo(draw.layer);
    $('drawPane').hidden = false; $('resultPane').hidden = true; $('recPane').hidden = true;
    $('drawBtn').classList.add('on');
    $('hint').classList.add('hide');
    dmsg(''); drawStats(); updateSheetH();
  }

  function endDraw() {
    draw.on = false;
    if (draw.layer) draw.layer.clearLayers();
    draw.wps = []; draw.segs = []; draw.markers = [];
    $('drawPane').hidden = true; $('resultPane').hidden = false;
    $('drawBtn').classList.remove('on');
    updateSheetH();
  }

  function saveDraw() {
    const pts = [];
    draw.segs.forEach((s) => { if (s) s.pts.forEach((p) => { const l = pts[pts.length - 1]; if (!l || l[0] !== p[0] || l[1] !== p[1]) pts.push(p); }); });
    if (draw.wps.length < 2 || pts.length < 2) { dmsg('حط نقطتين على الأقل.'); return; }
    if (!$('dVehicle').value || !$('dLine').value.trim()) { dmsg('اختار وسيلة المواصلات واكتب اسم الخط.'); return; }
    const now = Date.now();
    const list = loadTraces();
    list.push({
      id: 'tr' + now, drawn: true, vehicle: $('dVehicle').value, line: $('dLine').value.trim(),
      from: $('dFrom').value.trim(), to: $('dTo').value.trim(),
      pts: pts.map((p, i) => [p[0], p[1], now + i, 0]),
    });
    saveTraces(list);
    ['dLine', 'dFrom', 'dTo'].forEach((k) => { $(k).value = ''; });
    $('dVehicle').value = '';
    renderTraces();
    runMatch();
    endDraw();
    $('recPane').hidden = false; $('resultPane').hidden = true; updateSheetH();
    recMsg('اتحفظ الخط على تليفونك بس. لو عايز تشاركه دوس «رفع» تحت.');
  }

  function closeRec() {
    if (rec.active) return;
    $('recPane').hidden = true;
    $('resultPane').hidden = false;
    document.querySelector('.sheet').classList.remove('recording');
    updateSheetH();
  }

  function startRec() {
    if (!navigator.geolocation) { recMsg('المتصفح مش بيدعم تحديد الموقع'); return; }
    const vehicle = $('fVehicle').value;
    if (!vehicle) { recMsg('اختار وسيلة المواصلات الأول.'); return; }
    rec = { active: true, paused: false, pausedMs: 0, pauseT: 0, newSeg: false, watchId: null, pts: [], t0: Date.now(), timer: null, line: null,
      meta: { vehicle, line: $('fLine').value.trim(), from: $('fFrom').value.trim(), tripId: rec.tripId || ('trip' + Date.now()) } };
    $('startRec').hidden = true;
    $('stopRec').hidden = false;
    $('pauseRec').hidden = false;
    $('discardRec').hidden = false;
    $('recBtn').classList.add('on');
    document.querySelector('.sheet').classList.add('recording');
    $('hint').classList.add('hide');
    updateSheetH();
    const notice = $('recNotice');
    if (notice) {
      notice.hidden = false;
      notice.classList.remove('hide');
      clearTimeout(startRec.noticeT);
      startRec.noticeT = setTimeout(() => { notice.classList.add('hide'); }, 9000);
    }
    recMsg('بنستنى إشارة الـ GPS…');
    traceLayer.clearLayers();
    rec.line = L.polyline([], { color: '#d94a4a', weight: 5 }).addTo(traceLayer);
    rec.watchId = navigator.geolocation.watchPosition(onPos, onPosErr, {
      enableHighAccuracy: true, maximumAge: 0, timeout: 20000,
    });
    rec.timer = setInterval(updateRecStats, 1000);
  }

  function onPos(p) {
    if (!rec.active) return;
    const { latitude: lat, longitude: lon, accuracy } = p.coords;
    if (rec.paused) { showUser(lat, lon, accuracy); return; }
    const pt = [lat, lon, Date.now(), Math.round(accuracy || 0)];
    if (rec.newSeg) { pt.push(1); rec.newSeg = false; rec.line = L.polyline([], { color: '#d94a4a', weight: 5 }).addTo(traceLayer); }
    rec.pts.push(pt);
    rec.line.addLatLng([lat, lon]);
    showUser(lat, lon, accuracy);
    if (rec.pts.length === 1) map.setView([lat, lon], 15);
    else map.panTo([lat, lon], { animate: true });
    $('recMsg').textContent = 'بننسجل… دقة الإشارة حوالي ' + ar(Math.round(accuracy || 0)) + ' متر.';
    if (rec.pts.length % 3 === 0) saveDraft();
    updateRecStats();
  }

  function saveDraft() {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ pts: rec.pts, meta: rec.meta })); } catch {}
  }

  function onPosErr(e) {
    if (!rec.active) return;
    const msg = e.code === 1 ? 'لازم تسمح للتطبيق باستخدام موقعك عشان التسجيل يشتغل.'
      : e.code === 2 ? 'مش لاقي إشارة موقع دلوقتي. جرّب في مكان مفتوح.'
      : 'خد وقت أطول من المتوقع لتحديد الموقع.';
    recMsg(msg);
  }

  function updateRecStats() {
    if (!rec.active) return;
    const secs = Math.round(((rec.paused ? rec.pauseT : Date.now()) - rec.t0 - rec.pausedMs) / 1000);
    $('recTime').textContent = ar(String(Math.floor(secs / 60)).padStart(2, '0')) + ':' + ar(String(secs % 60).padStart(2, '0'));
    let dist = 0;
    for (let i = 1; i < rec.pts.length; i++) {
      if (rec.pts[i][4]) continue;
      dist += km({ lat: rec.pts[i][0], lon: rec.pts[i][1] }, { lat: rec.pts[i - 1][0], lon: rec.pts[i - 1][1] });
    }
    $('recDist').textContent = fmtKm(dist);
    $('recPts').textContent = ar(rec.pts.length);
  }

  function stopRec() {
    if (!rec.active) return;
    navigator.geolocation.clearWatch(rec.watchId);
    clearInterval(rec.timer);
    saveDraft();
    if (rec.paused) { rec.pausedMs += Date.now() - rec.pauseT; rec.paused = false; }
    $('pauseRec').textContent = '⏸ توقف مؤقت'; $('recBtn').classList.remove('paused');
    rec.active = false;
    $('recBtn').classList.remove('on');
    $('stopRec').hidden = true;
    $('pauseRec').hidden = true;
    $('discardRec').hidden = true;
    const sh = document.querySelector('.sheet');
    sh.classList.remove('recording');
    sh.classList.add('ending');
    $('endForm').hidden = false;
    $('startRec').hidden = true;
    $('fTo').value = '';
    updateSheetH();
    recMsg('');
  }

  function finishLeg(next) {
    const pts = rec.pts.slice();
    const to = $('fTo').value.trim();
    const sh = document.querySelector('.sheet');
    sh.classList.remove('ending');
    $('endForm').hidden = true;
    $('startRec').hidden = false;
    try { localStorage.removeItem(DRAFT_KEY); } catch {}
    if (pts.length < 2) {
      recMsg('المسار قصير جدًا (' + ar(pts.length) + ' نقطة)، مش هينفع نحفظه.');
    } else {
      const list = loadTraces();
      list.push({ id: 'tr' + Date.now(), pts, ...rec.meta, to, partial: !!next });
      saveTraces(list);
      renderTraces();
      runMatch();
      recMsg(next ? 'اتحفظ الجزء ده. اكتب بيانات المواصلة اللي بعدها وادوس ابدأ.' : 'اتحفظ على تليفونك بس. لو عايز تشاركه دوس «رفع» تحت (بيتبعت للمراجعة وممكن يظهر على الخريطة العامة).');
    }
    if (next) { $('fFrom').value = to; $('fLine').value = ''; rec.tripId = rec.meta && rec.meta.tripId; }
    else { rec.tripId = null; $('fLine').value = ''; $('fFrom').value = ''; $('fVehicle').value = ''; }
    rec.pts = [];
    updateSheetH();
  }

  function recoverDraft() {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      localStorage.removeItem(DRAFT_KEY);
      if (!d || !d.pts || d.pts.length < 2) return;
      const list = loadTraces();
      list.push({ id: 'tr' + Date.now(), pts: d.pts, ...(d.meta || {}), to: '', partial: true, recovered: true });
      saveTraces(list);
    } catch {}
  }

  function togglePause() {
    if (!rec.active) return;
    if (!rec.paused) {
      rec.paused = true; rec.pauseT = Date.now();
      $('pauseRec').textContent = '▶ كمّل التسجيل';
      $('recBtn').classList.add('paused');
      recMsg('التسجيل متوقف مؤقتًا. الوقت والمسافة مش بيتحسبوا.');
    } else {
      rec.pausedMs += Date.now() - rec.pauseT;
      rec.paused = false; rec.newSeg = true;
      $('pauseRec').textContent = '⏸ توقف مؤقت';
      $('recBtn').classList.remove('paused');
      recMsg('');
    }
    saveDraft();
  }

  function discardRec() {
    if (!rec.active) return;
    navigator.geolocation.clearWatch(rec.watchId);
    clearInterval(rec.timer);
    rec.active = false;
    rec.pts = [];
    try { localStorage.removeItem(DRAFT_KEY); } catch {}
    $('startRec').hidden = false;
    $('stopRec').hidden = true;
    $('pauseRec').hidden = true;
    $('discardRec').hidden = true;
    $('recBtn').classList.remove('on');
    document.querySelector('.sheet').classList.remove('recording');
    updateSheetH();
    traceLayer.clearLayers();
    $('recTime').textContent = ar('00:00');
    $('recDist').textContent = '٠ كم';
    $('recPts').textContent = '٠';
    recMsg('اتلغى، مفيش حاجة اتحفظت.');
  }

  function showUser(lat, lon, acc) {
    userLayer.clearLayers();
    if (acc) L.circle([lat, lon], { radius: acc, color: '#1a73e8', weight: 1, fillColor: '#1a73e8', fillOpacity: 0.12, interactive: false, pane: 'userPane' }).addTo(userLayer);
    L.marker([lat, lon], { icon: L.divIcon({ className: '', html: '<div class="user-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false, keyboard: false, pane: 'userPane' }).addTo(userLayer);
  }

  function locate() {
    if (!navigator.geolocation) { recMsg('المتصفح مش بيدعم تحديد الموقع'); return; }
    if (locWatch != null && userLayer.getLayers().length) {
      const l = userLayer.getLayers().find((x) => x.getLatLng && !x.getRadius);
      if (l) { map.setView(l.getLatLng(), Math.max(map.getZoom(), 16)); return; }
    }
    $('hint').textContent = 'بندور على موقعك…';
    $('hint').classList.remove('hide');
    locFirst = true;
    if (locWatch != null) navigator.geolocation.clearWatch(locWatch);
    locWatch = navigator.geolocation.watchPosition((p) => {
      const { latitude: lat, longitude: lon, accuracy } = p.coords;
      showUser(lat, lon, accuracy);
      if (locFirst) { locFirst = false; map.setView([lat, lon], 16); $('hint').classList.add('hide'); }
    }, (e) => {
      $('hint').textContent = e.code === 1 ? 'لازم تسمح للمتصفح باستخدام موقعك' : 'مش لاقي إشارة موقع دلوقتي';
      $('hint').classList.remove('hide');
      locWatch = null;
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  }

  function recMsg(t) { $('recMsg').textContent = t; }

  function updateSheetH() {
    const s = document.querySelector('.sheet');
    document.getElementById('app').style.setProperty('--sheetH', s.offsetHeight + 'px');
    // the sheet is in flow, so a taller pane shrinks the map: tell Leaflet, or its canvas and tiles keep the old size
    if (map) map.invalidateSize();
  }

  function exportGeoJson() {
    const list = loadTraces();
    const fc = {
      type: 'FeatureCollection',
      features: list.map((t) => ({
        type: 'Feature',
        properties: { id: t.id, points: t.pts.length, started: new Date(t.pts[0][2]).toISOString(), source: 'tareek-recorder', vehicle: t.vehicle || null, line: t.line || null, from: t.from || null, to: t.to || null, partial: !!t.partial, trip: t.tripId || null },
        geometry: { type: 'LineString', coordinates: t.pts.map((p) => [p[1], p[0]]) },
      })),
    };
    const blob = new Blob([JSON.stringify(fc)], { type: 'application/geo+json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'tareek-traces.geojson';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  /* ---------- كل الخطوط: browse the surveyed TfC lines ---------- */
  const MODE_ORDER = ['P_O_14', 'CTA', 'CTA_M', 'P_B_8', 'COOP', 'BOX', 'MM', 'GRN', 'LTRA_M'];
  const arNorm = (s) => String(s || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ').trim().toLowerCase();
  let lineLayer, lineStopLayer, lineLimit = 60;

  const lineModeRank = (ag) => { const i = MODE_ORDER.indexOf(ag); return i < 0 ? 99 : i; };

  // One entry per real line: the two directions of a line share a name and a mode.
  function buildLines() {
    const g = new Map();
    for (const r of state.data.routes) {
      if (!r.pts || r.pts.length < 2) continue;
      const k = r.na + '|' + r.ag;
      let ln = g.get(k);
      if (!ln) { ln = { na: r.na, ag: r.ag, dirs: [], stops: 0 }; g.set(k, ln); }
      ln.dirs.push(r);
      if (r.st && r.st.length > ln.stops) ln.stops = r.st.length;
    }
    state.lines = [...g.values()].sort((a, b) => lineModeRank(a.ag) - lineModeRank(b.ag) || a.na.localeCompare(b.na, 'ar'));
  }

  function renderModeChips() {
    const counts = new Map();
    for (const l of state.lines) counts.set(l.ag, (counts.get(l.ag) || 0) + 1);
    const order = [...counts.keys()].sort((a, b) => lineModeRank(a) - lineModeRank(b));
    const box = $('lineModes');
    box.innerHTML = `<button type="button" class="chip active" data-ag="all">الكل (${ar(state.lines.length)})</button>` +
      order.map((ag) => `<button type="button" class="chip" data-ag="${esc(ag)}">${esc(ag === 'LTRA_M' ? 'ميني باص (LTRA)' : modeName(ag))} (${ar(counts.get(ag))})</button>`).join('');
    box.querySelectorAll('.chip').forEach((el) => el.addEventListener('click', () => {
      state.lineMode = el.dataset.ag;
      box.querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === el));
      lineLimit = 60;
      renderLines();
    }));
  }

  function lineMeta(ln) {
    const bits = [modeName(ln.ag)];
    if (ln.dirs.length > 1) bits.push('اتجاهين');
    bits.push(ar(ln.stops) + ' محطة');
    return bits.join(' · ');
  }

  function renderLines() {
    const box = $('linesList');
    if (!state.lines) return;
    const q = arNorm($('lineQ').value);
    let list = state.lines;
    if (state.lineMode && state.lineMode !== 'all') list = list.filter((l) => l.ag === state.lineMode);
    if (q) list = list.filter((l) => arNorm(l.na).includes(q));
    $('linesCount').textContent = q || (state.lineMode !== 'all')
      ? ar(list.length) + ' خط في النتيجة من ' + ar(state.lines.length)
      : ar(state.lines.length) + ' خط مسح ميداني، تدوس على أي خط يترسم على الخريطة';
    if (!list.length) {
      box.innerHTML = '<p class="muted small">مفيش خط بالاسم ده. جرّب كلمة أقصر زي «رمسيس» أو «المعادي».</p>';
      return;
    }
    const show = list.slice(0, lineLimit);
    box.innerHTML = show.map((l) => `<button type="button" class="line-row" data-id="${esc(l.na + '|' + l.ag)}">
        <span class="ln-name">${esc(l.na)}</span>
        <small>${lineMeta(l)}</small>
      </button>`).join('') +
      (list.length > show.length
        ? `<button type="button" class="chip plain" id="moreLines">شوف ${ar(Math.min(150, list.length - show.length))} كمان (فاضل ${ar(list.length - show.length)})</button>`
        : '');
    box.querySelectorAll('.line-row').forEach((el) => el.addEventListener('click', () => {
      const ln = state.lines.find((x) => x.na + '|' + x.ag === el.dataset.id);
      if (ln) openLine(ln, 0);
    }));
    const more = $('moreLines');
    if (more) more.addEventListener('click', () => { lineLimit += 150; renderLines(); });
  }

  function clearLineDraw() {
    if (lineLayer) lineLayer.clearLayers();
    if (lineStopLayer) lineStopLayer.clearLayers();
    state.selLine = null;
  }

  function openLine(ln, dir) {
    state.selLine = { ln, dir: dir || 0 };
    $('linesList').hidden = true;
    $('linesCount').hidden = true;
    $('lineDetail').hidden = false;
    renderLineDetail();
  }

  function closeLineDetail() {
    $('lineDetail').hidden = true;
    $('lineDetail').innerHTML = '';
    $('linesList').hidden = false;
    $('linesCount').hidden = false;
  }

  function renderLineDetail() {
    const sel = state.selLine;
    if (!sel) return;
    const ln = sel.ln;
    const r = ln.dirs[sel.dir] || ln.dirs[0];
    if (!lineLayer) { lineLayer = L.layerGroup().addTo(map); lineStopLayer = L.layerGroup().addTo(map); }
    lineLayer.clearLayers();
    lineStopLayer.clearLayers();
    L.polyline(r.pts.map((p) => [p[0], p[1]]), { color: '#0f6f8f', weight: 6, opacity: 0.95, lineCap: 'round' }).addTo(lineLayer);
    const stops = (r.st || []).map((si) => state.data.stops[si]).filter(Boolean);
    stops.forEach((s, i) => {
      const end = i === 0 || i === stops.length - 1;
      L.circleMarker([s[2], s[3]], { radius: end ? 6 : 3.4, color: '#0f6f8f', weight: 2, fillColor: end ? '#0f6f8f' : '#fff', fillOpacity: 1 })
        .addTo(lineStopLayer).bindTooltip(ar(i + 1) + '. ' + s[0]);
    });
    map.invalidateSize();
    map.fitBounds(L.latLngBounds(r.pts.map((p) => [p[0], p[1]])), { padding: [30, 30] });
    let len = 0;
    for (let i = 1; i < r.pts.length; i++) len += km({ lat: r.pts[i - 1][0], lon: r.pts[i - 1][1] }, { lat: r.pts[i][0], lon: r.pts[i][1] });
    const first = stops[0] ? stops[0][0] : '؟';
    const last = stops.length ? stops[stops.length - 1][0] : '؟';
    $('lineDetail').innerHTML = `
      <div class="rec-head">
        <h3>${esc(ln.na)}</h3>
        <button type="button" class="chip plain small-chip" id="lineBack">رجوع للقايمة</button>
      </div>
      <p class="muted small" style="margin:2px 0 8px">${lineMeta(ln)} · ${fmtKm(len)}</p>
      <div class="row">
        ${ln.dirs.length > 1 ? `<button type="button" class="chip" id="flipDir">↔ الاتجاه التاني</button>` : ''}
        <button type="button" class="chip plain" id="hideLine">امسح الرسم</button>
      </div>
      <p class="muted small" style="margin:0 0 6px">بيبدأ من <b>${esc(first)}</b> وينتهي عند <b>${esc(last)}</b>. المحطات اللي تحت مرقّمة بنفس ترتيب الخط.</p>
      <ol class="stop-list">${stops.map((s, i) => `<li><span class="n">${ar(i + 1)}.</span>${esc(s[0])}</li>`).join('')}</ol>
      <p class="muted small">المواعيد مش متاحة: بيانات المسح دي بتقول الخطوط والمحطات، مش مواعيد وصول حقيقية.</p>`;
    $('lineBack').addEventListener('click', closeLineDetail);
    $('hideLine').addEventListener('click', () => { clearLineDraw(); closeLineDetail(); });
    const flip = $('flipDir');
    if (flip) flip.addEventListener('click', () => { openLine(ln, sel.dir ? 0 : 1); });
  }

  // Lines with a stop near the middle of the map.
  function showNearby() {
    const c = map.getCenter();
    const out = [];
    for (const ln of state.lines) {
      let best = null;
      for (const r of ln.dirs) {
        for (const si of (r.st || [])) {
          const s = state.data.stops[si];
          if (!s) continue;
          const d = km({ lat: s[2], lon: s[3] }, { lat: c.lat, lon: c.lng });
          if (!best || d < best.d) best = { d, name: s[0] };
        }
      }
      if (best && best.d < 0.45) out.push({ ln, d: best.d, name: best.name });
    }
    out.sort((a, b) => a.d - b.d);
    closeLineDetail();
    $('linesCount').textContent = out.length
      ? ar(out.length) + ' خط بيقف على بعد أقل من ٤٥٠ متر من نص الخريطة'
      : 'مفيش خط مسجّل بيقف قريب من نص الخريطة. حرّك الخريطة على شارع رئيسي وجرّب تاني.';
    const box = $('linesList');
    box.innerHTML = out.slice(0, 40).map((x) => `<button type="button" class="line-row" data-id="${esc(x.ln.na + '|' + x.ln.ag)}">
        <span class="ln-name">${esc(x.ln.na)}</span>
        <small>${lineMeta(x.ln)} · أقرب محطة: ${esc(x.name)} (${fmtWalk(x.d)})</small>
      </button>`).join('');
    box.querySelectorAll('.line-row').forEach((el) => el.addEventListener('click', () => {
      const ln = state.lines.find((x2) => x2.na + '|' + x2.ag === el.dataset.id);
      if (ln) openLine(ln, 0);
    }));
  }

  /* ---------- ui wiring ---------- */

  function bindUi() {
    $('searchForm').addEventListener('submit', (e) => { e.preventDefault(); doSearch($('searchQ').value); });
    $('pickOrigin').addEventListener('click', () => { state.pick = 'origin'; $('pickOrigin').classList.add('active'); $('pickDest').classList.remove('active'); });
    $('pickDest').addEventListener('click', () => { state.pick = 'dest'; $('pickDest').classList.add('active'); $('pickOrigin').classList.remove('active'); });
    $('resetBtn').addEventListener('click', () => {
      state.origin = null; state.dest = null; state.pick = 'origin'; state.matches = [];
      $('pickOrigin').classList.add('active'); $('pickDest').classList.remove('active');
      selLayer.clearLayers(); altLayer.clearLayers(); markerLayer.clearLayers();
      if (searchLayer) searchLayer.clearLayers();
      renderPins();
      $('searchRes').innerHTML = ''; $('searchQ').value = '';
      renderResults();
    });
    $('locBtn').addEventListener('click', locate);
    $('layerBtn').addEventListener('click', () => {
      const sat = !map.hasLayer(satLayer);
      if (sat) { map.addLayer(satLayer); map.removeLayer(baseLayer); } else { map.addLayer(baseLayer); map.removeLayer(satLayer); }
      $('layerBtn').classList.toggle('sat', sat);
    });
    $('recBtn').addEventListener('click', () => {
      if (draw.on) endDraw();
      $('recPane').hidden = false;
      $('resultPane').hidden = true;
      updateSheetH();
    });
    $('drawBtn').addEventListener('click', () => { if (rec.active) return; if (draw.on) endDraw(); else startDraw(); });
    $('dUndo').addEventListener('click', undoWaypoint);
    $('dSave').addEventListener('click', saveDraw);
    $('dCancel').addEventListener('click', endDraw);
    $('closeDraw').addEventListener('click', endDraw);
    $('sheetHandle').addEventListener('click', () => { if (draw.on) endDraw(); else closeRec(); });
    $('closeRec').addEventListener('click', closeRec);
    $('microOnly').addEventListener('click', () => {
      state.microOnly = !state.microOnly;
      $('microOnly').classList.toggle('active', state.microOnly);
      runMatch();
    });
    $('metroChip').addEventListener('click', () => {
      state.metroOn = !state.metroOn;
      $('metroChip').classList.toggle('active', state.metroOn);
      drawMetro();
      runMatch();
    });
    $('linesBtn').addEventListener('click', () => {
      if (draw.on) endDraw();
      $('linesPane').hidden = false;
      $('resultPane').hidden = true;
      $('recPane').hidden = true;
      document.getElementById('app').classList.add('linesOpen');
      $('hint').classList.add('hide');
      updateSheetH();
      setTimeout(updateSheetH, 320);
      renderLines();
    });
    $('closeLines').addEventListener('click', () => {
      $('linesPane').hidden = true;
      $('resultPane').hidden = false;
      document.getElementById('app').classList.remove('linesOpen');
      updateSheetH();
      setTimeout(updateSheetH, 320);
    });
    $('lineSearch').addEventListener('submit', (e) => { e.preventDefault(); lineLimit = 60; renderLines(); });
    $('lineQ').addEventListener('input', () => { lineLimit = 60; renderLines(); });
    $('nearBtn').addEventListener('click', showNearby);
    $('clearLine').addEventListener('click', () => { clearLineDraw(); renderLines(); });
    window.addEventListener('resize', updateSheetH);
    $('startRec').addEventListener('click', startRec);
    $('stopRec').addEventListener('click', stopRec);
    $('pauseRec').addEventListener('click', togglePause);
    $('discardRec').addEventListener('click', discardRec);
    $('saveEnd').addEventListener('click', () => finishLeg(false));
    $('saveNext').addEventListener('click', () => finishLeg(true));
    $('backEnd').addEventListener('click', () => { /* resume not supported: save as is */ finishLeg(false); });
    $('exportAll').addEventListener('click', exportGeoJson);
  }

  function showUpdateBanner(reg) {
    const el = $('updateBar');
    if (!el || !el.hidden) return;
    el.hidden = false;
    $('updateNow').addEventListener('click', () => {
      try { if (reg && reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) { /* older worker */ }
      setTimeout(() => location.reload(), 600);
    });
  }

  function registerSw() {
    if ('serviceWorker' in navigator) {
      const hadSw = !!navigator.serviceWorker.controller;
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        // a new version took over: reload once so it shows without the user doing anything
        if (hadSw && !reloaded && !rec.active && !draw.on) { reloaded = true; location.reload(); }
      });
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
        const check = () => { reg.update().catch(() => {}); };
        check();
        // a new version that installed but is not in charge yet: tell the rider instead of leaving him on the old app
        const maybeWaiting = () => { if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner(reg); };
        maybeWaiting();
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(reg);
          });
        });
        // a home-screen app resumes instead of reloading, so look again every time it comes back
        document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
        window.addEventListener('focus', check);
        setInterval(check, 30 * 60 * 1000);
      }).catch(() => {});
    }
    let deferred = null;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferred = e;
      $('installBtn').hidden = false;
    });
    $('installBtn').addEventListener('click', async () => {
      if (!deferred) return;
      deferred.prompt();
      await deferred.userChoice;
      deferred = null;
      $('installBtn').hidden = true;
    });
  }

  // One retry before giving up: the first fetch can lose a race with a service worker swap.
  async function loadAll() {
    const grab = async () => Promise.all([
      fetch('data/routes.json').then((r) => { if (!r.ok) throw new Error('routes ' + r.status); return r.json(); }),
      fetch('data/metro.json').then((r) => r.json()).catch(() => null),
      fetch('data/rail.json').then((r) => r.json()).catch(() => null),
      fetch('data/community.json').then((r) => r.json()).catch(() => null),
    ]);
    try {
      return await grab();
    } catch (e) {
      await new Promise((r) => setTimeout(r, 900));
      return await grab();
    }
  }

  function showLoadError() {
    const el = $('loadErr');
    if (!el) return;
    el.hidden = false;
    $('loadRetry').addEventListener('click', () => location.reload());
  }

  async function init() {
    let loaded;
    try {
      loaded = await loadAll();
    } catch (e) {
      showLoadError();
      return;
    }
    const [routes, metro, rail, community] = loaded;
    state.rail = rail;
    state.community = (community && community.traces || []).map((c) => ({ community: true, id: c.id, vehicle: c.vehicle, line: c.line, from: c.from, to: c.to, pts: c.c.map((p) => [p[1], p[0], 0, 0]) }));
    state.data = routes;
    state.metro = metro;
    buildLines();
    renderModeChips();
    setupMap();
    drawMetro();
    map.on('zoomend moveend', updateStationLabels);
    bindUi();
    recoverDraft();
    renderTraces();
    registerSw();
    updateSheetH();
    state.pick = 'origin';
    runMatch();
    map.setView([CAIRO.lat, CAIRO.lon], 12);
  }

  window.__mb = { state, map: () => map, startRec, stopRec, loadTraces, runMatch, drawMetro, showUpdateBanner };
  document.addEventListener('DOMContentLoaded', init);
})();
