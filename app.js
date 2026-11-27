/* طريقك — خريطة الميكروباص والأتوبيس والمترو + تسجيل المشاوير */
(() => {
  'use strict';

  const AR = '٠١٢٣٤٥٦٧٨٩';
  const ar = (s) => String(s).replace(/[0-9]/g, (d) => AR[+d]);
  const KY = 111.2; // km per degree of latitude
  const TRACE_KEY = 'mb_traces_v1';
  const PRESET_ORIGIN = { lat: 30.064951, lon: 31.244744 };
  const PRESET_DEST = { lat: 29.9696, lon: 31.2693 };
  const CAIRO = { lat: 30.045, lon: 31.24 };

  const state = { pick: 'origin', origin: null, dest: null, sel: 0, matches: [], data: null, metro: null, microOnly: false, metroOn: true };
  let map, netLayer, metroLayer, selLayer, altLayer, markerLayer, traceLayer, recLine;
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

  function runMatch() {
    const { origin, dest } = state;
    if (!origin || !dest) { state.matches = []; renderResults(); return; }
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
    state.matches = out.slice(0, 3);
    state.sel = 0;
    drawMatches();
    renderResults();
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
        L.polyline([[state.origin.lat, state.origin.lon], [m.bo.lat, m.bo.lon]], { color: '#251f21', weight: 2, dashArray: '6 5' }).addTo(selLayer);
        if (state.dest) L.polyline([[m.bd.lat, m.bd.lon], [state.dest.lat, state.dest.lon]], { color: '#251f21', weight: 2, dashArray: '6 5' }).addTo(selLayer);
        L.circleMarker([m.bo.lat, m.bo.lon], { radius: 7, color: '#4f8f7f', weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(selLayer).bindTooltip('ركوب');
        L.circleMarker([m.bd.lat, m.bd.lon], { radius: 7, color: '#d94a4a', weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(selLayer).bindTooltip('نزول');
      } else {
        L.polyline(latlngs, { color: '#9ec4b8', weight: 3.5, opacity: 0.85 }).addTo(altLayer);
      }
    });
    L.circleMarker([state.origin.lat, state.origin.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#4f8f7f', fillOpacity: 1 }).addTo(markerLayer).bindTooltip('من هنا');
    if (state.dest) L.circleMarker([state.dest.lat, state.dest.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#d94a4a', fillOpacity: 1 }).addTo(markerLayer).bindTooltip('لحد هنا');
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
        </dl>
      </article>` : `
      <article class="result${i === state.sel ? ' sel' : ''}" data-i="${i}">
        <h3>${ar(i + 1)}. ${m.r.na} <span class="mode">${modeName(m.r.ag)}</span></h3>
        <dl class="facts">
          <dt>الاتجاه</dt><dd>${m.r.ha || m.r.hs || ''}</dd>
          <dt>تركب من</dt><dd>${(m.boardStop || 'أقرب نقطة على الخط')}، ${fmtWalk(m.bo.dist)}</dd>
          <dt>تنزل عند</dt><dd>${(m.dropStop || 'أقرب نقطة على الخط')}، ${fmtWalk(m.bd.dist)}</dd>
          <dt>مشوار العربية</dt><dd>${fmtKm(m.rideKm)}</dd>
        </dl>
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

  function setPoint(kind, latlng) {
    const p = { lat: latlng.lat, lon: latlng.lng };
    if (kind === 'origin') { state.origin = p; state.pick = 'dest'; }
    else { state.dest = p; state.pick = 'origin'; }
    $('pickOrigin').classList.toggle('active', state.pick === 'origin');
    $('pickDest').classList.toggle('active', state.pick === 'dest');
    $('hint').classList.add('hide');
    runMatch();
  }

  function setupMap() {
    map = L.map('map', { preferCanvas: true, zoomControl: false, attributionControl: true })
      .setView([CAIRO.lat, CAIRO.lon], 11);
    // Tile source is swappable without a rebuild: set localStorage mb_tiles
    // (e.g. a MapTiler/Stadia keyed URL) to change the basemap.
    const TILE_URL = localStorage.getItem('mb_tiles') || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    L.tileLayer(TILE_URL, {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    L.control.zoom({ position: 'topleft' }).addTo(map);
    netLayer = L.layerGroup().addTo(map);
    metroLayer = L.layerGroup().addTo(map);
    altLayer = L.layerGroup().addTo(map);
    selLayer = L.layerGroup().addTo(map);
    markerLayer = L.layerGroup().addTo(map);
    traceLayer = L.layerGroup().addTo(map);
    map.on('click', (e) => setPoint(state.pick, e.latlng));
  }

  // Metro lines (OSM route geometry) drawn on top of the bus network.
  function drawMetro() {
    if (!metroLayer || !state.metro) return;
    metroLayer.clearLayers();
    if (!state.metroOn) return;
    for (const ln of state.metro.lines) {
      L.polyline(ln.pts.map((p) => [p[0], p[1]]), {
        color: ln.color, weight: ln.approx ? 4 : 5, opacity: 0.92, lineCap: 'round',
        dashArray: ln.approx ? '10 7' : null,
      }).addTo(metroLayer).bindTooltip(ln.na + (ln.approx ? ' — تقريبي' : ' — ' + (ln.mode || 'مترو')), { sticky: true });
      for (const st of ln.stations) {
        L.circleMarker([st.lat, st.lon], { radius: 3.2, color: ln.color, weight: 2, fillColor: '#fff', fillOpacity: 1 })
          .addTo(metroLayer).bindTooltip(st.name);
      }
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

  function traceStats(t) {
    let dist = 0;
    for (let i = 1; i < t.pts.length; i++) {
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
        <div><b>${when}</b><small>${fmtKm(s.dist)} · ${ar(Math.round(s.dur / 60))} دقيقة · ${ar(t.pts.length)} نقطة</small></div>
        <div class="acts"><button data-act="show">عرض</button><button data-act="del">حذف</button></div>
      </div>`;
    }).join('');
    box.querySelectorAll('.trace').forEach((el) => {
      const id = el.dataset.id;
      el.querySelector('[data-act="show"]').addEventListener('click', () => showTrace(id));
      el.querySelector('[data-act="del"]').addEventListener('click', () => {
        saveTraces(loadTraces().filter((t) => t.id !== id));
        renderTraces();
        traceLayer.clearLayers();
      });
    });
  }

  function showTrace(id) {
    const t = loadTraces().find((x) => x.id === id);
    if (!t) return;
    traceLayer.clearLayers();
    const line = L.polyline(t.pts.map((p) => [p[0], p[1]]), { color: '#2f6f8f', weight: 4 }).addTo(traceLayer);
    map.fitBounds(line.getBounds(), { padding: [30, 30] });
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
    rec = { active: true, watchId: null, pts: [], t0: Date.now(), timer: null, line: null };
    $('startRec').hidden = true;
    $('stopRec').hidden = false;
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
    rec.pts.push([lat, lon, Date.now(), Math.round(accuracy || 0)]);
    rec.line.addLatLng([lat, lon]);
    if (rec.pts.length === 1) map.setView([lat, lon], 15);
    else map.panTo([lat, lon], { animate: true });
    $('recMsg').textContent = 'بننسجل… دقة الإشارة حوالي ' + ar(Math.round(accuracy || 0)) + ' متر.';
    updateRecStats();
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
    const secs = Math.round((Date.now() - rec.t0) / 1000);
    $('recTime').textContent = ar(String(Math.floor(secs / 60)).padStart(2, '0')) + ':' + ar(String(secs % 60).padStart(2, '0'));
    let dist = 0;
    for (let i = 1; i < rec.pts.length; i++) {
      dist += km({ lat: rec.pts[i][0], lon: rec.pts[i][1] }, { lat: rec.pts[i - 1][0], lon: rec.pts[i - 1][1] });
    }
    $('recDist').textContent = fmtKm(dist);
    $('recPts').textContent = ar(rec.pts.length);
  }

  function stopRec() {
    if (!rec.active) return;
    navigator.geolocation.clearWatch(rec.watchId);
    clearInterval(rec.timer);
    const pts = rec.pts.slice();
    rec.active = false;
    $('startRec').hidden = false;
    $('stopRec').hidden = true;
    $('discardRec').hidden = true;
    $('recBtn').classList.remove('on');
    document.querySelector('.sheet').classList.remove('recording');
    updateSheetH();
    if (pts.length < 5) {
      recMsg('المسار قصير جدًا (' + ar(pts.length) + ' نقطة)، مش هينفع نحفظه.');
      return;
    }
    const list = loadTraces();
    list.push({ id: 'tr' + Date.now(), pts });
    saveTraces(list);
    renderTraces();
    recMsg('اتحفظ على تليفونك. تقدر تنزّله GeoJSON من تحت.');
  }

  function discardRec() {
    if (!rec.active) return;
    navigator.geolocation.clearWatch(rec.watchId);
    clearInterval(rec.timer);
    rec.active = false;
    rec.pts = [];
    $('startRec').hidden = false;
    $('stopRec').hidden = true;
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

  function recMsg(t) { $('recMsg').textContent = t; }

  function updateSheetH() {
    const s = document.querySelector('.sheet');
    document.getElementById('app').style.setProperty('--sheetH', s.offsetHeight + 'px');
  }

  function exportGeoJson() {
    const list = loadTraces();
    const fc = {
      type: 'FeatureCollection',
      features: list.map((t) => ({
        type: 'Feature',
        properties: { id: t.id, points: t.pts.length, started: new Date(t.pts[0][2]).toISOString(), source: 'tareek-recorder' },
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

  /* ---------- ui wiring ---------- */

  function bindUi() {
    $('pickOrigin').addEventListener('click', () => { state.pick = 'origin'; $('pickOrigin').classList.add('active'); $('pickDest').classList.remove('active'); });
    $('pickDest').addEventListener('click', () => { state.pick = 'dest'; $('pickDest').classList.add('active'); $('pickOrigin').classList.remove('active'); });
    $('resetBtn').addEventListener('click', () => {
      state.origin = null; state.dest = null; state.pick = 'origin'; state.matches = [];
      $('pickOrigin').classList.add('active'); $('pickDest').classList.remove('active');
      selLayer.clearLayers(); altLayer.clearLayers(); markerLayer.clearLayers();
      renderResults();
    });
    $('locBtn').addEventListener('click', () => {
      navigator.geolocation.getCurrentPosition((p) => {
        const latlng = { lat: p.coords.latitude, lng: p.coords.longitude };
        map.setView([latlng.lat, latlng.lng], 15);
        setPoint('origin', latlng);
      }, () => recMsg('متعذر تحديد موقعك.'), { enableHighAccuracy: true, timeout: 10000 });
    });
    $('recBtn').addEventListener('click', () => {
      $('recPane').hidden = false;
      $('resultPane').hidden = true;
      document.querySelector('.sheet').style.setProperty('--sheetH', '320px');
    });
    $('sheetHandle').addEventListener('click', closeRec);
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
    window.addEventListener('resize', updateSheetH);
    $('startRec').addEventListener('click', startRec);
    $('stopRec').addEventListener('click', stopRec);
    $('discardRec').addEventListener('click', discardRec);
    $('exportAll').addEventListener('click', exportGeoJson);
  }

  function registerSw() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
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

  async function init() {
    const [routes, metro] = await Promise.all([
      fetch('data/routes.json').then((r) => r.json()),
      fetch('data/metro.json').then((r) => r.json()).catch(() => null),
    ]);
    state.data = routes;
    state.metro = metro;
    setupMap();
    drawNetwork();
    drawMetro();
    bindUi();
    renderTraces();
    registerSw();
    updateSheetH();
    state.origin = PRESET_ORIGIN;
    state.dest = PRESET_DEST;
    state.pick = 'origin';
    runMatch();
    const m = state.matches[0];
    if (m) map.fitBounds(L.latLngBounds(m.pts.map((p) => [p[0], p[1]])), { padding: [24, 24] });
    else map.setView([CAIRO.lat, CAIRO.lon], 12);
  }

  window.__mb = { state, map: () => map, startRec, stopRec, loadTraces, runMatch, drawMetro };
  document.addEventListener('DOMContentLoaded', init);
})();
