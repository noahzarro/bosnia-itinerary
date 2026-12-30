// Full-screen month-style calendar (fixed window, no month switching).
// Multi-day things (stays in a city, the rental car) are bars across the days; trains/buses are timed items.
(function () {
  const START = '2027-05-10'; // Monday; 6 weeks => 10 May – 20 Jun, covering mid May to mid June
  const WEEKS = 6;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const addDays = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  const diff = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);
  const day = (iso) => iso.slice(0, 10);

  function collect(segments, stays) {
    const bars = [], timed = [];
    stays.forEach((st) => bars.push({
      id: st.id, from: day(st.from), to: day(st.to), color: st.color, kind: 'stay',
      label: `☾ ${st.place} · ${st.nights} night${st.nights > 1 ? 's' : ''}`,
    }));
    segments.forEach((s) => {
      const leg = s.legs[0];
      if (s.durationMin >= 1440) {
        bars.push({ id: s.id, from: day(s.depAt), to: day(s.arrAt), color: s.color, kind: 'trip', label: `${leg.product} · ${s.from} → ${s.to}` });
        return;
      }
      timed.push({ id: s.id, day: day(s.depAt), time: s.dep, text: `${s.from} → ${s.to}`, color: s.color });
      if (day(s.arrAt) !== day(s.depAt)) timed.push({ id: s.id, day: day(s.arrAt), time: s.arr, text: `arrive ${s.to}`, color: s.color, arr: true });
    });
    return { bars, timed };
  }

  function render(el, { segments, stays, onPick }) {
    const { bars, timed } = collect(segments, stays);
    let html = `<div class="cal-dow">${DOW.map((d) => `<div>${d}</div>`).join('')}</div><div class="cal-weeks">`;
    for (let w = 0; w < WEEKS; w++) {
      const days = Array.from({ length: 7 }, (_, i) => addDays(START, w * 7 + i));
      const inWeek = bars
        .filter((b) => b.to >= days[0] && b.from <= days[6])
        .map((b) => ({ b, s: Math.max(0, diff(days[0], b.from)), e: Math.min(6, diff(days[0], b.to)) }))
        .sort((x, y) => x.s - y.s || (y.e - y.s) - (x.e - x.s));
      const laneEnds = [];
      inWeek.forEach((x) => {
        let lane = laneEnds.findIndex((end) => end < x.s);
        if (lane < 0) { lane = laneEnds.length; laneEnds.push(-1); }
        laneEnds[lane] = x.e; x.lane = lane;
      });
      const lanes = laneEnds.length;
      html += `<div class="cal-week"><div class="cal-bg">${days.map((_, i) => `<div class="cal-cell${i > 4 ? ' we' : ''}"></div>`).join('')}</div>`;
      html += `<div class="cal-fg" style="grid-template-rows: 30px repeat(${lanes}, 22px) 1fr">`;
      days.forEach((d, i) => {
        const dd = Number(d.slice(8)), m = Number(d.slice(5, 7)) - 1;
        html += `<div class="cal-num" style="grid-column:${i + 1}">${dd === 1 || (w === 0 && i === 0) ? `<small>${MONTHS[m]}</small>` : ''}${dd}</div>`;
      });
      inWeek.forEach(({ b, s, e, lane }) => {
        const cl = b.from < days[0] ? ' cl' : '', cr = b.to > days[6] ? ' cr' : '';
        html += `<button class="cal-bar ${b.kind}${cl}${cr}" style="grid-column:${s + 1}/${e + 2};grid-row:${lane + 2};--c:${b.color}" data-pick="${esc(b.id)}" title="${esc(b.label)}">${esc(b.label)}</button>`;
      });
      days.forEach((d, i) => {
        const items = timed.filter((t) => t.day === d).sort((x, y) => x.time.localeCompare(y.time));
        html += `<div class="cal-day" style="grid-column:${i + 1};grid-row:${lanes + 2}">${items.map((t) =>
          `<button class="cal-item${t.arr ? ' arr' : ''}" style="--c:${t.color}" data-pick="${esc(t.id)}" title="${esc(t.time + ' ' + t.text)}"><i></i><b>${esc(t.time)}</b><span>${esc(t.text)}</span></button>`).join('')}</div>`;
      });
      html += '</div></div>';
    }
    html += '</div>';
    el.innerHTML = html;
    el.onclick = (e) => { const b = e.target.closest('[data-pick]'); if (b) onPick(b.dataset.pick); };
  }

  window.TripCalendar = { render };
})();
