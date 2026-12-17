// Chord chart renderer (bar grid) with live playhead. Used by member app, admin preview and PDF export.
import { buildTimeline, transposeChord, parseTimeSig, isRest, beatSec } from './theory.js';

export const CHART_CSS = `
.cc{--cc-ink:#0B2545;--cc-line:#C9D4E3;--cc-mu:#64748B;--cc-hl:#1F6FEB;--cc-hlbg:#E3EDFF;--cc-bg:#fff;color:var(--cc-ink);background:var(--cc-bg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;padding:14px 14px 18px;border-radius:10px}
.cc-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px;margin-bottom:10px}
.cc-head h2{margin:0;font-size:24px;font-weight:800;letter-spacing:-.01em;flex:1 1 100%}
.cc-head span{font-size:13px;color:var(--cc-mu);font-weight:600}
.cc-head b{color:var(--cc-ink)}
.cc-sec{margin-top:12px}
.cc-sec-h{display:flex;align-items:baseline;gap:8px;margin-bottom:4px}
.cc-sec-h b{font-size:13px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;background:var(--cc-ink);color:#fff;padding:2px 8px;border-radius:5px}
.cc-sec-h small{font-size:11px;color:var(--cc-mu);font-weight:600}
.cc-sec-h .warn{color:#C2410C}
.cc-tm{display:inline-flex;gap:4px;align-items:center;font-size:12px;font-weight:800;color:#B42318;background:#FEF3F2;border:1px solid #FDA29B;border-radius:6px;padding:1px 7px}
.cc-bar .odd{position:absolute;top:2px;right:4px;font-size:10px;font-weight:800;color:#B42318}
.cc-row{display:grid;grid-template-columns:repeat(var(--cc-cols,4),minmax(0,1fr));border-left:2px solid var(--cc-ink)}
.cc-bar{position:relative;display:flex;flex-wrap:nowrap;align-content:center;min-height:52px;border-right:1.5px solid var(--cc-ink);border-bottom:1px solid var(--cc-line);cursor:pointer;overflow:hidden}
.cc-bar .n{position:absolute;top:2px;left:4px;font-size:10px;color:var(--cc-mu);font-weight:700}
.cc-seg{position:relative;flex:0 0 calc(var(--w) * 100%);box-sizing:border-box;display:flex;align-items:center;padding:13px 3px 4px 7px;min-width:0;font-size:21px;font-weight:750;white-space:nowrap;overflow:hidden;letter-spacing:-.01em}
.cc-seg .tx{display:inline-block;white-space:nowrap}
.cc-seg.stack .tx{white-space:normal;line-height:1.05}
.cc-seg.stack .sl{display:block}
.cc-seg.nat{flex:0 0 auto;padding-right:6px}
.cc-bar.wrapped{flex-wrap:wrap;align-content:flex-start;padding-top:12px}
.cc-bar.wrapped .cc-seg{padding-top:2px;font-size:15px}
.cc-seg.over.first{justify-content:flex-start}
.cc-bar.wrapped .cc-seg+.cc-seg{border-left:1px dashed var(--cc-line)}
.cc-seg+.cc-seg{border-left:1px dashed var(--cc-line)}
.cc-seg.cont{color:var(--cc-mu);font-weight:600;font-size:16px}.cc-seg .rest{height:1.2em;width:auto;vertical-align:-.2em;opacity:.75}.cc-seg.isrest::after{background:repeating-linear-gradient(90deg,var(--cc-line) 0 5px,transparent 5px 9px)}.cc-seg .held{opacity:.55;font-weight:600}.cc-seg::after{content:'';position:absolute;left:3px;right:3px;bottom:3px;height:3px;border-radius:2px;background:var(--cc-line);opacity:.9}.cc-seg.cont::after{left:0;opacity:.5}.cc-seg.on::after{background:var(--cc-hl);opacity:1}.cc-seg.tight{padding-left:2px;padding-right:1px;letter-spacing:-.03em}.cc-seg.over{overflow:visible;z-index:2;justify-content:flex-end}.cc-seg.over .tx{background:var(--cc-bg);padding:0 1px 0 3px;border-radius:3px;box-shadow:-2px 0 0 var(--cc-bg)}
.cc-seg .sl{font-weight:600;font-size:.8em;color:var(--cc-mu)}
.cc-bar.pick{background:repeating-linear-gradient(135deg,#F4F7FB 0 6px,#fff 6px 12px)}
.cc-pick{display:grid;grid-template-columns:minmax(0,1fr) repeat(3,minmax(0,1fr));border-left:2px solid var(--cc-ink)}
.cc-bar.cur{background:var(--cc-hlbg)}
.cc-bar .ly{flex-basis:100%;order:9;padding:0 6px 4px 8px;font-size:13px;line-height:1.25;font-weight:500;color:var(--cc-mu);white-space:normal;overflow-wrap:anywhere}
.cc-bar.haslyr{align-content:space-between;min-height:64px}
.cc-seg.on{color:var(--cc-hl)}
.cc-ph{position:absolute;top:0;bottom:0;left:0;width:3px;will-change:transform;background:var(--cc-hl);border-radius:2px;pointer-events:none;box-shadow:0 0 0 2px rgba(31,111,235,.18)}
.cc-empty{color:var(--cc-mu);padding:18px 4px}
.cc.dark{--cc-ink:#E6EDF7;--cc-line:#2C3A52;--cc-mu:#8FA1BC;--cc-hl:#6EA8FF;--cc-hlbg:#16284A;--cc-bg:#0B1424}
.cc.dark .cc-sec-h b{background:#E6EDF7;color:#0B1424}
.cc.dark .cc-bar.pick{background:#111D33}
@media (max-width:420px){.cc-seg{font-size:18px;padding-left:4px;padding-right:2px}.cc-bar .n{font-size:9px}}
@media print{.cc{padding:0}.cc-bar{min-height:46px}.cc-ph{display:none}.cc-bar.cur{background:none}}
`;
let cssDone = false;
function ensureCss() { if (cssDone || typeof document === 'undefined') return; cssDone = true; const s = document.createElement('style'); s.textContent = CHART_CSS; document.head.appendChild(s); }

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// quarter-rest glyph for 'L' (lặng)
const REST_SVG = '<svg class="rest" viewBox="0 0 12 28" aria-label="Lặng"><path d="M3.5 1.5 L8.6 7.6 Q5.2 10.6 5.6 12.8 Q6 14.6 8.8 17.6 Q5 16.6 4.2 18.6 Q3.6 20.6 6.2 24.6 Q1.4 21.4 2.2 18.2 Q3 15.6 6.4 16 L3.2 11.8 Q6.4 9 5.4 6.6 Q5 5.4 3.5 1.5 Z" fill="currentColor"/></svg>';
function chordHtml(c) { if (isRest(c)) return REST_SVG; const [a, b] = String(c).split('/'); return esc(a) + (b ? `<span class="sl">/${esc(b)}</span>` : ''); }

// chord segments inside time window [from, to)
function segmentsIn(chords, from, to) {
  const out = [];
  for (const ch of chords) {
    const s = Math.max(from, ch.t), e = Math.min(to, ch.t + ch.dur);
    if (e > s + 1e-6) out.push({ c: ch.c, from: s, to: e, isStart: Math.abs(ch.t - s) < 1e-6, ch });
  }
  return out;
}

/**
 * renderChart(el, song, {semis, targetKey, header, cols, dark, onBarClick(barNo, timeT), scroller})
 * returns { setTime(t|null), setBeat (legacy: beat in first tempo), timeline }
 */
export function renderChart(el, song, opts = {}) {
  ensureCss();
  const tl = buildTimeline(song);
  const semis = opts.semis || 0;
  const tr = (c) => transposeChord(c, semis, opts.targetKey || song.key);
  const cols = opts.cols || 4;
  const key = opts.targetKey || song.key;
  const ts = parseTimeSig(song.timeSig);
  const barCell = (b, cls = '') => {
    const segs = segmentsIn(tl.chords, b.t, b.t + b.dur);
    const inner = segs.length ? segs.map((sg, i) => `<div class="cc-seg ${sg.isStart ? '' : 'cont'}${isRest(sg.c) ? ' isrest' : ''}" style="--w:${((sg.to - sg.from) / b.dur).toFixed(3)}" data-ct="${sg.ch.t}">${sg.isStart ? `<span class="tx">${chordHtml(tr(sg.c))}</span>` : ((sg.to - sg.from) / b.dur >= 0.45 && !isRest(sg.c) ? `<span class="tx held">(${chordHtml(tr(sg.c))})</span>` : '')}</div>`).join('')
      : `<div class="cc-seg cont" style="--w:1"></div>`;
    const odd = !b.pickup && b.beats < b.full ? `<span class="odd">${b.beats}/${b.unit}</span>` : '';
    const ly = opts.lyrics?.[b.n];
    return `<div class="cc-bar ${cls}${ly ? ' haslyr' : ''}" data-bar="${b.n}" data-from="${b.t}" data-to="${b.t + b.dur}">${b.n > 0 ? `<span class="n">${b.n}</span>` : '<span class="n">lấy đà</span>'}${odd}${inner}${ly ? `<div class="ly">${String(ly).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</div>` : ''}</div>`;
  };
  const changes = [];
  for (const s of tl.sections) if (s.tempoChange || s.meterChange) changes.push(s);
  let html = `<div class="cc ${opts.dark ? 'dark' : ''}" style="--cc-cols:${cols}">`;
  if (opts.header !== false) {
    html += `<div class="cc-head"><h2>${esc(song.title)}</h2>${song.artist ? `<span>${esc(song.artist)}</span>` : ''}${key ? `<span>Key <b>${esc(key)}</b></span>` : ''}${!tl.noTempo ? `<span><b>${tl.first.bpm}</b> BPM</span>` : ''}<span><b>${tl.first.ts.beats}/${tl.first.ts.unit}</b></span><span><b>${tl.totalBars || 0}</b> ô</span>${changes.length ? `<span class="cc-tm">${changes.length} lần đổi nhịp/tempo</span>` : ''}</div>`;
  }
  if (!tl.sections.length) html += `<div class="cc-empty">Chưa có hợp âm.</div>`;
  if (tl.pickup) html += `<div class="cc-sec"><div class="cc-sec-h"><b>Lấy đà</b><small>${tl.pickup.beats} phách</small></div><div class="cc-pick">${barCell(tl.pickup, 'pick')}</div></div>`;
  const baseBpm = +song.bpm || tl.first.bpm, baseTs = `${ts.beats}/${ts.unit}`;
  for (const s of tl.sections) {
    const bars = tl.bars.filter(b => b.sec === s.si);
    const showT = s.tempoChange || (s.si === 0 && s.bpm !== baseBpm && !tl.noTempo);
    const showM = s.meterChange || (s.si === 0 && s.timeSig !== baseTs);
    const badge = showT || showM ? `<span class="cc-tm">${showT ? `${/\/8$/.test(s.timeSig) ? "♪" : "♩"} = ${s.bpm}` : ''}${showT && showM ? ' · ' : ''}${showM ? s.timeSig : ''}</span>` : '';
    html += `<div class="cc-sec"><div class="cc-sec-h"><b>${esc(s.name || 'Đoạn')}</b>${badge}<small>ô ${s.startBar}–${s.endBar} · ${s.bars} ô${s.oddLast ? ` · <span class="warn">ô cuối ${s.oddLast}/${s.ts.unit}</span>` : ''}</small></div><div class="cc-row">`;
    html += bars.map(b => barCell(b)).join('');
    html += `</div></div>`;
  }
  html += `</div>`;
  el.innerHTML = html;
  const root = el.firstElementChild;
  const barEls = [...root.querySelectorAll('.cc-bar')];
  if (opts.onBarClick) root.addEventListener('click', (e) => { const b = e.target.closest('.cc-bar'); if (b) opts.onBarClick(+b.dataset.bar, +b.dataset.from); });

  let curBar = null, curSeg = null, ph = null, lastScroll = 0, barW = 0, segs = [];
  // per bar: its chord segments with their time spans (no DOM queries per frame)
  const segMap = new Map(barEls.map(b => [b, [...b.querySelectorAll('.cc-seg')].map(sg => { const ct = +sg.dataset.ct; const ch = tl.chords.find(c => Math.abs(c.t - ct) < 1e-6); return ch ? { sg, a: ch.t, b: ch.t + ch.dur } : null; }).filter(Boolean)]));
  const spans = barEls.map(b => [+b.dataset.from, +b.dataset.to]);
  let lastIdx = 0;
  const findBar = (t) => { // bars are in time order: check the last one and its neighbour first
    for (const i of [lastIdx, lastIdx + 1]) if (spans[i] && t >= spans[i][0] - 1e-6 && t < spans[i][1] - 1e-6) return (lastIdx = i), barEls[i];
    const i = spans.findIndex(([a, z]) => t >= a - 1e-6 && t < z - 1e-6); if (i >= 0) lastIdx = i; return i >= 0 ? barEls[i] : null;
  };
  function setTime(t) {
    if (t == null || !isFinite(t)) { if (curBar || ph) { curBar?.classList.remove('cur'); curSeg?.classList.remove('on'); ph?.remove(); curBar = curSeg = ph = null; } return; }
    const bar = findBar(t);
    if (bar !== curBar) {
      curBar?.classList.remove('cur'); curBar = bar || null; curBar?.classList.add('cur');
      if (curBar) {
        if (!ph) { ph = document.createElement('div'); ph.className = 'cc-ph'; }
        curBar.appendChild(ph); barW = curBar.clientWidth; segs = segMap.get(curBar) || [];
        const now = performance.now(); const sc = opts.scroller;
        if (sc && now - lastScroll > 400) {
          const r = curBar.getBoundingClientRect(), sr = sc === window ? { top: 0, bottom: innerHeight } : sc.getBoundingClientRect();
          const margin = (sr.bottom - sr.top) * 0.18;
          const inset = sc === window ? (parseFloat(getComputedStyle(el).getPropertyValue('--mmet-top')) || 0) + 48 : 0; // pinned view switcher + mini metronome on the song page
          if (r.top < sr.top + Math.max(margin, inset) || r.bottom > sr.bottom - margin * 1.6) { curBar.scrollIntoView({ block: 'center', behavior: 'smooth' }); lastScroll = now; }
        }
      } else ph?.remove();
    }
    if (curBar && ph) {
      const f = +curBar.dataset.from, to = +curBar.dataset.to;
      ph.style.transform = `translate3d(${(((t - f) / (to - f)) * barW - 1).toFixed(1)}px,0,0)`; // compositor only — no layout per frame
      let seg = null; for (const x of segs) if (t >= x.a && t < x.b) { seg = x.sg; break; }
      if (seg !== curSeg) { curSeg?.classList.remove('on'); curSeg = seg; curSeg?.classList.add('on'); }
    }
  }
  // shrink chord text until it fits its segment (long chords / several chords in one bar on phones)
  const MIN = 13; // smallest readable chord size; below that, chords of a busy bar wrap onto a 2nd line
  // batched: all writes, then all reads — one layout pass instead of one per chord
  const fit = () => {
    const all = [...root.querySelectorAll('.cc-seg')].map(sg => ({ sg, tx: sg.querySelector('.tx') })).filter(x => x.tx);
    for (const bar of barEls) bar.classList.remove('wrapped');
    for (const x of all) { x.sg.style.fontSize = ''; x.sg.classList.remove('stack', 'nat', 'tight', 'over', 'first'); }
    if (!all.length) return;
    const cs0 = getComputedStyle(all[0].sg); const pad = parseFloat(cs0.paddingLeft) + parseFloat(cs0.paddingRight);
    for (const x of all) { x.avail = x.sg.clientWidth - pad; x.w = x.tx.scrollWidth; }
    const over = all.filter(x => x.w > x.avail + 0.5); // incl. slivers narrower than the padding (their name was hidden)
    if (!over.length) { if (ph && curBar) barW = curBar.clientWidth; return; }
    for (const x of over) x.fs = parseFloat(getComputedStyle(x.sg).fontSize);
    for (const x of over) x.sg.style.fontSize = Math.max(MIN, Math.floor(x.fs * Math.max(1, x.avail) / x.w)) + 'px'; // text width scales with font size
    let still = over.filter(x => x.tx.scrollWidth > x.avail + 0.5);
    const slash = still.filter(x => x.tx.querySelector('.sl')); slash.forEach(x => x.sg.classList.add('stack'));
    still = still.filter(x => !slash.includes(x) || x.tx.scrollWidth > x.avail + 0.5);
    // keep every chord at its true share of the bar (Dm on the last half-beat stays narrow); shrink harder instead
    // (reads and writes in separate passes: one layout instead of one per chord)
    for (const x of still) { x.sg.classList.remove('stack'); x.sg.classList.add('tight'); }
    for (const x of still) { x.av = x.sg.clientWidth - 3; x.sw = Math.max(1, x.tx.scrollWidth); x.fs1 = parseFloat(x.sg.style.fontSize || x.fs); }
    for (const x of still) x.sg.style.fontSize = Math.max(12, Math.floor(x.fs1 * x.av / x.sw)) + 'px';
    // a chord on a sliver of the bar (e.g. the last half-beat): keep its slot narrow and let the name
    // spill left over the previous chord's empty space, so the name stays readable and the rhythm stays true
    for (const x of still) if (x.tx.scrollWidth > x.sg.clientWidth - 2) x.sg.classList.add('over');
    const overs = still.filter(x => x.sg.classList.contains('over'));
    for (const x of overs) { // don't cover the previous chord's name — measure all first, then resize
      const prev = x.sg.previousElementSibling?.classList.contains('cc-seg') ? x.sg.previousElementSibling : null, ptx = prev?.querySelector('.tx'); // the bar number is not a chord
      const free = prev ? prev.clientWidth - (ptx ? ptx.getBoundingClientRect().width + 7 : 0) : 0;
      x.room = x.sg.clientWidth - 1 + Math.max(0, free); x.tw = x.tx.getBoundingClientRect().width; x.first = !prev; x.fs2 = parseFloat(x.sg.style.fontSize || x.fs); }
    for (const x of overs) { if (x.first) x.sg.classList.add('first'); if (x.tw > x.room) x.sg.style.fontSize = Math.max(9, Math.floor(x.fs2 * x.room / x.tw)) + 'px'; }
    // a bar too busy for that (e.g. 7 chords in one bar on a phone): its chords flow onto 2 lines at a readable size, in order
    const busy = new Set(still.filter(x => x.sg.classList.contains('over') && x.tx.getBoundingClientRect().width > x.room + 1).map(x => x.sg.parentElement));
    for (const bar of busy) { bar.classList.add('wrapped'); for (const sg of bar.querySelectorAll('.cc-seg')) { sg.classList.remove('tight', 'over', 'first', 'stack'); sg.classList.add('nat'); sg.style.fontSize = ''; } }
    if (ph && curBar) barW = curBar.clientWidth;
  };
  let fitT = 0; const schedFit = (ms = 0) => { clearTimeout(fitT); fitT = setTimeout(fit, ms); };
  schedFit(0);
  if (window.ResizeObserver) { let w = 0; const ro = new ResizeObserver(() => { const cw = root.clientWidth; if (cw === w) return; const first = !w; w = cw; if (!first) schedFit(80); }); ro.observe(root); }
  if (document.fonts?.ready) document.fonts.ready.then(() => schedFit(0));
  return { setTime, setBeat: (b) => setTime(b == null ? null : b * beatSec(tl.first.ts, tl.first.bpm)), timeline: tl, fit };
}

// Print-ready HTML document of a chart (admin: "Xuất PDF")
export function chartPrintHtml(song, innerHtml) {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${esc(song.title)} – chord chart</title>
<style>${CHART_CSS}@page{size:A4;margin:14mm}body{margin:0}.cc-bar{break-inside:avoid}.cc-sec{break-inside:avoid}</style></head>
<body>${innerHtml}<script>setTimeout(()=>print(),300)<\/script></body></html>`;
}
