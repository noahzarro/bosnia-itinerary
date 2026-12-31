// Classic script (not type="module") so index.html also works from file://.
// The Lyne web components are loaded from the CDN with dynamic import().
const LYNE = 'https://esm.sh/@sbb-esta/lyne-elements@5.16.1/';
const LYNE_X = 'https://esm.sh/@sbb-esta/lyne-elements-experimental@5.16.1/';
const lyneReady = Promise.all([
  ...['card', 'icon', 'title', 'link', 'button'].map((m) => import(`${LYNE}${m}.js`)),
  ...['pearl-chain-time', 'pearl-chain-legacy'].map((m) => import(`${LYNE_X}${m}.js`)),
]).catch((err) => console.error('Failed to load SBB Lyne components', err));

const DATA = window.ITINERARY;
const PALETTE = ['#ff5a5f', '#ffb020', '#2dd4a7', '#4cc2ff', '#b794f6', '#ff8fd0', '#c6e84a', '#fb923c', '#f0abfc'];
const MAP_STYLE = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

// `base` is the immutable data; `segments` is rebuilt from it plus the user's edits (see recompute()).
const base = DATA.segments.map((s, i) => ({ ...s, index: i, color: PALETTE[i % PALETTE.length] }));
const segments = [];
const EDIT_KEY = 'bosnia-itinerary-edits-v1';
let edits = {}; // { [segmentId]: { shift: days, end: days } }
try { edits = JSON.parse(localStorage.getItem(EDIT_KEY) || '{}'); } catch { edits = {}; }
edits = Object.fromEntries(Object.entries(edits).filter(([id]) => base.some((s) => s.id === id)));
let uiReady = false;
let mapReady = false;
const legKey = (seg, leg) => `${seg.id}|${leg}`;

/* ---------------------------------------------------------------- helpers */
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const dayOf = (iso) => iso.slice(0, 10);
const fmtDay = (iso) => new Date(dayOf(iso) + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtDayParts = (iso) => {
  const [wd, rest] = fmtDay(iso).replace(',', '').split(/ (.+)/);
  return `<b>${wd}</b>${rest}`;
};
const addDaysStr = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const shiftIso = (iso, n) => (n ? addDaysStr(iso.slice(0, 10), n) + iso.slice(10) : iso);
function shiftUrl(url, n) {
  // sbb.ch links: move the search day and drop the trip index (it would no longer match the result list)
  if (!url || !n || !/sbb\.ch/.test(url)) return url;
  const u = new URL(url);
  const day = u.searchParams.get('day');
  if (!day) return url;
  u.searchParams.set('day', addDaysStr(day, n));
  u.searchParams.delete('trip');
  return u.toString();
}
const dayDiff = (a, b) => Math.round((new Date(dayOf(b)) - new Date(dayOf(a))) / 864e5);
const fmtDuration = (min) => {
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  return [d && `${d} d`, h && `${h} h`, m && !d && `${m} min`].filter(Boolean).join(' ') || '0 min';
};

/* ----------------------------------------------------------- list (left) */
const timelineEl = document.getElementById('timeline');
document.getElementById('title').textContent = DATA.title;

const minutesBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 60000);
// drop the UTC offset so the component shows the local timetable time regardless of the viewer's time zone
const wallClock = (iso) => iso.slice(0, 19);

function legRow(seg, leg) {
  return `
    <li class="leg-row" data-seg="${seg.id}" data-leg="${leg.key}" tabindex="0" role="button" aria-label="${esc(`${leg.product} ${leg.number || ''} ${leg.from} to ${leg.to}`)}">
      <sbb-icon name="picto:${esc(leg.vehicleIcon || 'train-right')}" style="--sbb-icon-svg-height:20px"></sbb-icon>
      ${leg.insignia ? `<sbb-icon name="${esc(leg.insignia)}" style="--sbb-icon-svg-height:20px"></sbb-icon>` : `<span class="prod-tag">${esc(leg.product)}</span>`}
      <span class="dir">${leg.direction ? `Direction ${esc(leg.direction)}` : esc(leg.to)}</span>
    </li>`;
}

function tripCard(seg) {
  const rides = seg.legs.filter((l) => l.type === 'ride');
  // pearl chain leg durations: from the previous transfer point (or departure) to this leg's arrival
  let prev = seg.depAt;
  const chainLegs = rides.map((l) => {
    const duration = minutesBetween(prev, l.arrAt); prev = l.arrAt;
    return { __typename: 'PTRideLeg', id: l.key, duration, departure: { time: l.depAt, delay: 0 }, arrival: { time: l.arrAt, delay: 0 },
      serviceJourney: { stopPoints: [{ stopStatus: 'PLANNED' }, { stopStatus: 'PLANNED' }] } };
  });
  return `
    <sbb-card color="white" class="trip" data-seg="${seg.id}" style="--c:${seg.color}">
      <sbb-card-button aria-label="${esc(`${seg.from} to ${seg.to}, ${seg.dep} to ${seg.arr}, ${seg.duration}`)}"></sbb-card-button>
      <ul class="leg-rows">${rides.map((l) => legRow(seg, l)).join('')}</ul>
      <sbb-pearl-chain-time class="chain" departure-time="${wallClock(seg.depAt)}" arrival-time="${wallClock(seg.arrAt)}" data-legs='${JSON.stringify(chainLegs)}'></sbb-pearl-chain-time>
      <div class="duration">${esc(seg.duration)}</div>
    </sbb-card>`;
}

function editControls(seg) {
  const e = edits[seg.id];
  if (seg.locked) return `<div class="seg-edit"><span class="locked"><sbb-icon name="lock-closed-small"></sbb-icon>Date fixed</span></div>`;
  const btn = (attr, d, label) => `<sbb-secondary-button size="s" ${attr}="${seg.id}" data-d="${d}" aria-label="${esc(label)}">${d < 0 ? '−' : '+'}1 day</sbb-secondary-button>`;
  const shift = e?.shift ? ` <span class="delta">${e.shift > 0 ? '+' : '−'}${Math.abs(e.shift)} d</span>` : '';
  const end = e?.end ? ` <span class="delta">${e.end > 0 ? '+' : '−'}${Math.abs(e.end)} d</span>` : '';
  return `<div class="seg-edit">
    <div class="edit-group"><span class="edit-label">Move${shift}</span>${btn('data-move', -1, 'Move one day earlier')}${btn('data-move', 1, 'Move one day later')}</div>
    ${seg.adjustableEnd ? `<div class="edit-group"><span class="edit-label">Rental length${end}</span>${btn('data-end', -1, 'Shorten rental by one day')}${btn('data-end', 1, 'Extend rental by one day')}</div>` : ''}
  </div>`;
}

function segmentHtml(seg, prev) {
  const startsNewDay = !prev || dayOf(prev.arrAt) !== dayOf(seg.depAt);
  const plus = dayDiff(seg.depAt, seg.arrAt);
  return `
    <li class="seg" data-seg="${seg.id}" style="--c:${seg.color}">
      <div class="tl">
        <div class="date">${startsNewDay ? fmtDayParts(seg.depAt) : `<b>${esc(seg.dep)}</b>`}</div>
        <span class="rail"></span><span class="dot"></span><span class="dot end"></span>
        <div class="time-end">${plus ? fmtDayParts(seg.arrAt) : `<b>${esc(seg.arr)}</b>`}</div>
      </div>
      <div class="content">
        <button class="seg-head" type="button" data-select-seg="${seg.id}"><span class="route">${esc(seg.from)} → ${esc(seg.to)}</span></button>
        ${tripCard(seg)}
        ${seg.url ? `<div class="seg-actions">
          <sbb-secondary-button-link size="m" href="${esc(seg.url)}" target="_blank" rel="noopener noreferrer" icon-name="arrow-right-small"${seg.note ? ` title="${esc(seg.note)}"` : ''}>${esc(seg.linkLabel || 'Open connection')}</sbb-secondary-button-link>
        </div>` : ''}
        ${editControls(seg)}
      </div>
    </li>`;
}

/* edits: every connection can be moved by whole days; the rental car can also be shortened/extended */
function derive(seg) {
  const e = edits[seg.id] || {};
  const sh = e.shift || 0, end = e.end || 0;
  if (!sh && !end) return seg;
  const depAt = shiftIso(seg.depAt, sh), arrAt = shiftIso(seg.arrAt, sh + end);
  const legs = seg.legs.map((l) => (l.type === 'ride' ? { ...l, depAt: shiftIso(l.depAt, sh), arrAt: shiftIso(l.arrAt, sh + end) } : l));
  const durationMin = minutesBetween(depAt, arrAt);
  return { ...seg, depAt, arrAt, legs, url: shiftUrl(seg.url, sh), durationMin, duration: end ? fmtDuration(durationMin) : seg.duration };
}
const isEdited = () => Object.keys(edits).length > 0;

/* overnight stays: derived from the gaps between consecutive connections */
let stays = [];
let stayAfter = new Map();
let totalNights = 0;
function computeStays() {
  stays = segments.slice(1).flatMap((next, i) => {
    const prev = segments[i];
    const nights = dayDiff(prev.arrAt, next.depAt);
    if (nights <= 0) return [];
    const place = prev.geo.stops.find((p) => p.kind === 'destination');
    return [{ id: `stay-${next.id}`, place: prev.to, nights, from: prev.arrAt, to: next.depAt, coord: place?.coord, color: prev.color, after: prev.id }];
  });
  stayAfter = new Map(stays.map((s) => [s.after, s]));
  totalNights = stays.reduce((n, s) => n + s.nights, 0);
}

function recompute() {
  const derived = base.map(derive).sort((x, y) => new Date(x.depAt) - new Date(y.depAt));
  segments.splice(0, segments.length, ...derived);
  computeStays();
  if (selection && !segments.some((s) => s.id === selection.seg) && !stays.some((s) => s.id === selection.seg)) selection = null;
  if (uiReady) { renderList(); updateEditBar(); }
  if (mapReady) { buildStayPins(); applySelectionToMap(false); }
  if (!document.getElementById('calendar').hidden) renderCalendar();
}

function adjust(id, key, delta) {
  const seg = base.find((s) => s.id === id);
  if (!seg || seg.locked || (key === 'end' && !seg.adjustableEnd)) return;
  const e = { shift: 0, end: 0, ...(edits[id] || {}) };
  e[key] += delta;
  const probe = { ...edits, [id]: e };
  const saved = edits; edits = probe;
  const d = derive(seg);
  edits = saved;
  if (minutesBetween(d.depAt, d.arrAt) <= 0) return; // arrival must stay after departure
  if (!e.shift && !e.end) delete edits[id]; else edits[id] = e;
  try { localStorage.setItem(EDIT_KEY, JSON.stringify(edits)); } catch { /* storage unavailable */ }
  recompute();
}

function resetEdits() {
  edits = {};
  try { localStorage.removeItem(EDIT_KEY); } catch { /* ignore */ }
  recompute();
}

function exportData() {
  const out = {
    title: DATA.title, generatedAt: DATA.generatedAt, editedAt: new Date().toISOString(),
    segments: base.map(derive).sort((x, y) => new Date(x.depAt) - new Date(y.depAt)).map(({ index, color, ...s }) => s),
  };
  const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'data.json' });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function updateEditBar() {
  const bar = document.getElementById('edit-bar');
  const n = Object.keys(edits).length;
  bar.hidden = n === 0;
  bar.querySelector('.count').textContent = `${n} edited connection${n > 1 ? 's' : ''}`;
}

function stayHtml(st) {
  const label = `${st.nights} night${st.nights > 1 ? 's' : ''} in ${st.place}`;
  return `
    <li class="stay" data-seg="${st.id}">
      <div class="tl"><span class="rail"></span><span class="moon"><sbb-icon name="moon-small"></sbb-icon></span></div>
      <div class="content">
        <sbb-card color="white" class="stay-card" data-seg="${st.id}">
          <sbb-card-button aria-label="${esc(label)}, ${esc(fmtDay(st.from))} to ${esc(fmtDay(st.to))}"></sbb-card-button>
          <div class="stay-row"><span class="stay-title">${esc(label)}</span><span class="stay-nights">${st.nights}<small>${st.nights > 1 ? 'nights' : 'night'}</small></span></div>
          <div class="stay-dates">${esc(fmtDay(st.from))} <span aria-hidden="true">→</span> ${esc(fmtDay(st.to))}</div>
        </sbb-card>
      </div>
    </li>`;
}

function gapHtml(prev, next) {
  const st = stayAfter.get(prev.id);
  if (st) return stayHtml(st);
  const min = Math.round((new Date(next.depAt) - new Date(prev.arrAt)) / 60000);
  if (min < 0) return `<li class="gap conflict"><div class="tl"><span class="rail"></span></div><div class="label">⚠ Overlap: this connection starts ${esc(fmtDuration(-min))} before the previous one arrives</div></li>`;
  if (min === 0) return '';
  return `<li class="gap"><div class="tl"><span class="rail"></span></div><div class="label">${esc(fmtDuration(min))} ${prev.to === next.from ? `in ${esc(prev.to)}` : `until departure · ${esc(prev.to)} → ${esc(next.from)}`}</div></li>`;
}

function renderList() {
  document.getElementById('summary').textContent =
    `${fmtDay(segments[0].depAt)} – ${fmtDay(segments.at(-1).arrAt)} · ${segments.length} connections · ${totalNights} nights · ${segments[0].from} → ${segments.at(-1).to}`;
  timelineEl.innerHTML = segments.map((s, i) => (i ? gapHtml(segments[i - 1], s) : '') + segmentHtml(s, segments[i - 1])).join('');
  timelineEl.querySelectorAll('sbb-pearl-chain-time').forEach((el) => { el.legs = JSON.parse(el.dataset.legs); });
  applySelectionToList();
}

/* ------------------------------------------------------------- selection */
let selection = null; // { seg, leg|null }

function select(sel, { fit = true, scroll = true } = {}) {
  selection = sel;
  history.replaceState(null, '', sel ? `#${sel.seg}${sel.leg != null ? '/' + sel.leg : ''}` : location.pathname + location.search);
  applySelectionToList();
  applySelectionToMap(fit);
  if (scroll && sel) {
    const el = timelineEl.querySelector(`li[data-seg="${sel.seg}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function applySelectionToList() {
  timelineEl.querySelectorAll('.seg').forEach((el) => el.classList.toggle('selected', !selection || el.dataset.seg === selection.seg));
  timelineEl.querySelectorAll('sbb-card.trip, sbb-card.stay-card').forEach((c) => c.classList.toggle('active', !!selection && c.dataset.seg === selection.seg));
  timelineEl.querySelectorAll('.leg-row').forEach((r) =>
    r.classList.toggle('on', !!selection && selection.leg != null && r.dataset.seg === selection.seg && r.dataset.leg === selection.leg));
}

function onListActivate(e) {
  const mv = e.target.closest('[data-move], [data-end]');
  if (mv) return adjust(mv.dataset.move ?? mv.dataset.end, mv.hasAttribute('data-move') ? 'shift' : 'end', Number(mv.dataset.d));
  const row = e.target.closest('.leg-row');
  if (row) return select({ seg: row.dataset.seg, leg: row.dataset.leg });
  const head = e.target.closest('[data-select-seg]');
  if (head) return select({ seg: head.dataset.selectSeg, leg: null });
  const card = e.target.closest('sbb-card.trip, sbb-card.stay-card');
  if (card) select({ seg: card.dataset.seg, leg: null });
}
timelineEl.addEventListener('click', onListActivate);
timelineEl.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('.leg-row')) { e.preventDefault(); onListActivate(e); } });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!document.getElementById('calendar').hidden) closeCalendar(); else select(null);
});

recompute();

/* -------------------------------------------------------------- map (right) */
const map = new maplibregl.Map({
  container: 'map', style: MAP_STYLE, center: [12, 46.5], zoom: 4, attributionControl: { compact: true }, cooperativeGestures: false,
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

const lineFeatures = segments.flatMap((s) => s.geo.lines.map((l) => ({
  type: 'Feature',
  properties: { seg: s.id, leg: l.leg, key: legKey(s, l.leg), color: s.color },
  geometry: { type: 'LineString', coordinates: l.coords },
})));
const stopFeatures = segments.flatMap((s) => s.geo.stops.filter((p) => p.kind === 'middle').map((p) => {
  const leg = s.legs.find((l) => l.key === p.leg);
  const row = leg?.stops?.find((r) => r.name === p.name);
  return {
    type: 'Feature',
    properties: { seg: s.id, leg: p.leg, key: legKey(s, p.leg), color: s.color, name: p.name, time: row ? (row.dep || row.arr || '') : '' },
    geometry: { type: 'Point', coordinates: p.coord },
  };
}));

const allBounds = (features) => {
  const b = new maplibregl.LngLatBounds();
  features.forEach((f) => (f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates).forEach((c) => b.extend(c)));
  return b;
};
const fit = (features) => {
  if (!features.length) return;
  const pad = { top: 90, bottom: 90, left: 90, right: 190 };
  map.fitBounds(allBounds(features), { padding: pad, duration: 900, maxZoom: 11 });
};

let pins = [];
function buildPins() {
  pins.forEach((p) => p.marker.remove());
  pins = [];
  const seen = new Map();
  segments.forEach((s) => {
    const ends = [['from', s.geo.stops.find((p) => p.kind === 'origin')], ['to', s.geo.stops.find((p) => p.kind === 'destination')]];
    ends.forEach(([which, p]) => {
      if (!p) return;
      const id = p.name + p.coord.map((c) => c.toFixed(2)).join();
      let entry = seen.get(id);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'pin-marker';
        el.style.setProperty('--c', s.color);
        el.innerHTML = `<i></i><span>${esc(p.name)}</span>`;
        const marker = new maplibregl.Marker({ element: el, anchor: 'left' }).setLngLat(p.coord).addTo(map);
        entry = { marker, el, segs: new Set(), name: p.name };
        seen.set(id, entry);
        pins.push(entry);
        el.addEventListener('click', (ev) => { ev.stopPropagation(); select({ seg: [...entry.segs][0], leg: null }); });
      }
      entry.segs.add(s.id);
    });
  });
}

let stayPins = [];
function buildStayPins() {
  stayPins.forEach((p) => p.marker.remove());
  stayPins = stays.filter((s) => s.coord).map((st) => {
    const el = document.createElement('div');
    el.className = 'stay-marker';
    el.innerHTML = `<span>☾ ${st.nights} night${st.nights > 1 ? 's' : ''}</span>`;
    el.addEventListener('click', (ev) => { ev.stopPropagation(); select({ seg: st.id, leg: null }); });
    const marker = new maplibregl.Marker({ element: el, anchor: 'top-left', offset: [-6, 12] }).setLngLat(st.coord).addTo(map);
    return { marker, el, stay: st };
  });
}

function applySelectionToMap(doFit) {
  if (!map.getLayer('legs-line')) return;
  const stay = selection && stays.find((s) => s.id === selection.seg);
  const keys = !selection || stay ? [] : selection.leg != null
    ? [legKey({ id: selection.seg }, selection.leg)]
    : segments.find((s) => s.id === selection.seg).legs.filter((l) => l.type === 'ride').map((l) => legKey({ id: selection.seg }, l.key));
  const filter = ['in', ['get', 'key'], ['literal', keys]];
  ['legs-hl-glow', 'legs-hl-casing', 'legs-hl-line', 'stops-hl'].forEach((id) => map.setFilter(id, filter));
  const dim = selection ? 0.22 : 1;
  map.setPaintProperty('legs-line', 'line-opacity', dim);
  map.setPaintProperty('legs-glow', 'line-opacity', selection ? 0.04 : 0.28);
  map.setPaintProperty('stops-mid', 'circle-opacity', selection ? 0.15 : 0.75);
  map.setPaintProperty('stops-mid', 'circle-stroke-opacity', selection ? 0.15 : 1);
  pins.forEach((p) => p.el.classList.toggle('dim', !!selection && !(stay ? p.name === stay.place : p.segs.has(selection.seg))));
  stayPins.forEach((p) => { p.el.classList.toggle('dim', !!selection && p.stay.id !== selection.seg); p.el.classList.toggle('on', !!selection && p.stay.id === selection.seg); });
  if (stay && doFit) { map.flyTo({ center: stay.coord, zoom: 9, duration: 900 }); return; }
  if (doFit) {
    const feats = !selection
      ? [...lineFeatures]
      : lineFeatures.filter((f) => keys.includes(f.properties.key));
    fit(feats);
  }
}

map.on('load', () => {
  map.addSource('legs', { type: 'geojson', data: { type: 'FeatureCollection', features: lineFeatures } });
  map.addSource('stops', { type: 'geojson', data: { type: 'FeatureCollection', features: stopFeatures } });
  const col = ['get', 'color'];
  const lineLayout = { 'line-cap': 'round', 'line-join': 'round' };
  map.addLayer({ id: 'legs-glow', type: 'line', source: 'legs', layout: lineLayout, paint: { 'line-color': col, 'line-width': 12, 'line-blur': 10, 'line-opacity': 0.28 } });
  map.addLayer({ id: 'legs-line', type: 'line', source: 'legs', layout: lineLayout, paint: { 'line-color': col, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 1.5, 9, 3.5], 'line-opacity': 1 } });
  map.addLayer({ id: 'stops-mid', type: 'circle', source: 'stops', minzoom: 4.5, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 4.5, 1.6, 9, 3.4], 'circle-color': '#0b0e14', 'circle-stroke-color': col, 'circle-stroke-width': 1.4, 'circle-opacity': 0.75 } });
  // highlight stack
  const none = ['in', ['get', 'key'], ['literal', []]];
  map.addLayer({ id: 'legs-hl-glow', type: 'line', source: 'legs', filter: none, layout: lineLayout, paint: { 'line-color': col, 'line-width': 22, 'line-blur': 14, 'line-opacity': 0.6 } });
  map.addLayer({ id: 'legs-hl-casing', type: 'line', source: 'legs', filter: none, layout: lineLayout, paint: { 'line-color': '#0b0e14', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 5, 9, 9] } });
  map.addLayer({ id: 'legs-hl-line', type: 'line', source: 'legs', filter: none, layout: lineLayout, paint: { 'line-color': col, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 3, 9, 6] } });
  map.addLayer({ id: 'stops-hl', type: 'circle', source: 'stops', filter: none, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 2.6, 9, 5], 'circle-color': '#fff', 'circle-stroke-color': col, 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'legs-hit', type: 'line', source: 'legs', layout: lineLayout, paint: { 'line-width': 16, 'line-opacity': 0 } });

  buildPins();
  buildStayPins();
  mapReady = true;
  const [hs, hl] = decodeURIComponent(location.hash.slice(1)).split('/');
  if (segments.some((s) => s.id === hs) || stays.some((s) => s.id === hs)) select({ seg: hs, leg: hl ?? null });
  else { applySelectionToMap(false); fit(lineFeatures); }

  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10 });
  map.on('mousemove', 'stops-mid', (e) => {
    map.getCanvas().style.cursor = 'pointer';
    const f = e.features[0];
    popup.setLngLat(f.geometry.coordinates).setHTML(`<b>${esc(f.properties.name)}</b>${esc(f.properties.time)}`).addTo(map);
  });
  map.on('mouseleave', 'stops-mid', () => { popup.remove(); map.getCanvas().style.cursor = ''; });
  map.on('mouseenter', 'legs-hit', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'legs-hit', () => { map.getCanvas().style.cursor = ''; });
  map.on('click', 'legs-hit', (e) => {
    const p = e.features[0].properties;
    select({ seg: p.seg, leg: p.leg }, { fit: false });
  });
  map.on('click', (e) => {
    if (!map.queryRenderedFeatures(e.point, { layers: ['legs-hit', 'stops-mid'] }).length) select(null);
  });
});

/* ---------------------------------------------------------- calendar + toolbar */
const calEl = document.getElementById('calendar');
function renderCalendar() {
  TripCalendar.render(document.getElementById('cal-body'), { segments, stays, onPick: (id) => { closeCalendar(); select({ seg: id, leg: null }); } });
}
function openCalendar() { calEl.hidden = false; renderCalendar(); calEl.querySelector('#cal-close').focus(); }
function closeCalendar() { calEl.hidden = true; }
document.getElementById('open-cal').addEventListener('click', openCalendar);
document.getElementById('cal-close').addEventListener('click', closeCalendar);
document.getElementById('export').addEventListener('click', exportData);
document.getElementById('reset').addEventListener('click', () => { if (confirm('Discard all edits?')) resetEdits(); });

lyneReady.then(() => { uiReady = true; renderList(); updateEditBar(); });
window.__select = select; // handy for debugging
