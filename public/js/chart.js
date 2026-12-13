// Chord chart renderer (bar grid) with live playhead. Used by member app, admin preview and PDF export.
import { chartLayout, transposeChord, parseTimeSig } from './theory.js';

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
.cc-row{display:grid;grid-template-columns:repeat(var(--cc-cols,4),minmax(0,1fr));border-left:2px solid var(--cc-ink)}
.cc-bar{position:relative;display:flex;min-height:52px;border-right:1.5px solid var(--cc-ink);border-bottom:1px solid var(--cc-line);cursor:pointer;overflow:hidden}
.cc-bar .n{position:absolute;top:2px;left:4px;font-size:10px;color:var(--cc-mu);font-weight:700}
.cc-seg{flex:var(--w) 1 0;display:flex;align-items:center;padding:12px 4px 4px 8px;min-width:0;font-size:21px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-seg+.cc-seg{border-left:1px dashed var(--cc-line)}
.cc-seg.cont{color:var(--cc-line);font-weight:600;font-size:18px}
.cc-seg .sl{font-weight:600;font-size:.8em;color:var(--cc-mu)}
.cc-bar.pick{background:repeating-linear-gradient(135deg,#F4F7FB 0 6px,#fff 6px 12px)}
.cc-pick{display:grid;grid-template-columns:minmax(0,1fr) repeat(3,minmax(0,1fr));border-left:2px solid var(--cc-ink)}
.cc-bar.cur{background:var(--cc-hlbg)}
.cc-seg.on{color:var(--cc-hl)}
.cc-ph{position:absolute;top:0;bottom:0;width:3px;background:var(--cc-hl);border-radius:2px;pointer-events:none;box-shadow:0 0 0 2px rgba(31,111,235,.18)}
.cc-empty{color:var(--cc-mu);padding:18px 4px}
.cc.dark{--cc-ink:#E6EDF7;--cc-line:#2C3A52;--cc-mu:#8FA1BC;--cc-hl:#6EA8FF;--cc-hlbg:#16284A;--cc-bg:#0B1424}
.cc.dark .cc-sec-h b{background:#E6EDF7;color:#0B1424}
.cc.dark .cc-bar.pick{background:#111D33}
@media (max-width:420px){.cc-seg{font-size:18px;padding-left:5px}}
@media print{.cc{padding:0}.cc-bar{min-height:46px}.cc-ph{display:none}.cc-bar.cur{background:none}}
`;
let cssDone = false;
function ensureCss() { if (cssDone || typeof document === 'undefined') return; cssDone = true; const s = document.createElement('style'); s.textContent = CHART_CSS; document.head.appendChild(s); }

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function chordHtml(c) { const [a, b] = String(c).split('/'); return esc(a) + (b ? `<span class="sl">/${esc(b)}</span>` : ''); }

// segments of chords inside [from, to)
function segmentsIn(chords, from, to) {
  const out = [];
  for (const ch of chords) {
    const s = Math.max(from, ch.start), e = Math.min(to, ch.start + ch.beats);
    if (e > s + 1e-9) out.push({ c: ch.c, from: s, to: e, isStart: Math.abs(ch.start - s) < 1e-9, ch });
  }
  return out;
}

/**
 * renderChart(el, song, {semis, targetKey, header, cols, dark, onBarClick})
 * returns { setBeat(beat|null), layout }
 */
export function renderChart(el, song, opts = {}) {
  ensureCss();
  const chart = song.chart || {};
  const L = chartLayout(chart, song.timeSig);
  const bpb = L.bpb;
  const semis = opts.semis || 0;
  const tr = (c) => transposeChord(c, semis, opts.targetKey);
  const cols = opts.cols || 4;
  const key = opts.targetKey || song.key;
  const ts = parseTimeSig(song.timeSig);
  const barCell = (barNo, from, to, cls = '') => {
    const segs = segmentsIn(L.chords, from, to);
    const inner = segs.length ? segs.map(s => `<div class="cc-seg ${s.isStart ? '' : 'cont'}" style="--w:${(s.to - s.from).toFixed(3)}" data-cs="${s.ch.start}">${s.isStart ? chordHtml(tr(s.c)) : (segs.length === 1 ? '%' : '·')}</div>`).join('')
      : `<div class="cc-seg cont" style="--w:1">${barNo > 0 ? '' : ''}</div>`;
    return `<div class="cc-bar ${cls}" data-bar="${barNo}" data-from="${from}" data-to="${to}">${barNo > 0 ? `<span class="n">${barNo}</span>` : '<span class="n">lấy đà</span>'}${inner}</div>`;
  };
  let html = `<div class="cc ${opts.dark ? 'dark' : ''}" style="--cc-cols:${cols}">`;
  if (opts.header !== false) {
    html += `<div class="cc-head"><h2>${esc(song.title)}</h2>${song.artist ? `<span>${esc(song.artist)}</span>` : ''}${key ? `<span>Tone <b>${esc(key)}</b></span>` : ''}${song.bpm ? `<span><b>${song.bpm}</b> BPM</span>` : ''}<span><b>${ts.beats}/${ts.unit}</b></span><span><b>${L.totalBars}</b> ô</span></div>`;
  }
  if (!L.sections.length) html += `<div class="cc-empty">Chưa có hợp âm.</div>`;
  if (L.pickup) {
    html += `<div class="cc-sec"><div class="cc-sec-h"><b>Lấy đà</b><small>${L.pickup} phách</small></div><div class="cc-pick">${barCell(0, -L.pickup, 0, 'pick')}</div></div>`;
  }
  for (const s of L.sections) {
    const bars = [];
    for (let b = s.startBar; b <= s.endBar; b++) bars.push(b);
    html += `<div class="cc-sec"><div class="cc-sec-h"><b>${esc(s.name || 'Đoạn')}</b><small>ô ${s.startBar}–${s.endBar} · ${s.bars} ô${s.incomplete ? ' · <span class="warn">ô cuối thiếu phách</span>' : ''}</small></div><div class="cc-row">`;
    html += bars.map(b => barCell(b, (b - 1) * bpb, b * bpb)).join('');
    html += `</div></div>`;
  }
  html += `</div>`;
  el.innerHTML = html;
  const root = el.firstElementChild;
  const bars = [...root.querySelectorAll('.cc-bar')];
  if (opts.onBarClick) root.addEventListener('click', (e) => { const b = e.target.closest('.cc-bar'); if (b) opts.onBarClick(+b.dataset.bar, +b.dataset.from); });

  let curBar = null, curSeg = null, ph = null, lastScroll = 0;
  function setBeat(beat) {
    if (beat == null || !isFinite(beat)) { curBar?.classList.remove('cur'); curSeg?.classList.remove('on'); ph?.remove(); curBar = curSeg = ph = null; return; }
    // pick first bar element containing beat (duplicates possible for odd section lengths)
    const bar = bars.find(b => beat >= +b.dataset.from - 1e-6 && beat < +b.dataset.to - 1e-6);
    if (bar !== curBar) {
      curBar?.classList.remove('cur'); curBar = bar || null; curBar?.classList.add('cur');
      if (curBar) {
        if (!ph) { ph = document.createElement('div'); ph.className = 'cc-ph'; }
        curBar.appendChild(ph);
        const now = performance.now();
        const sc = opts.scroller;
        if (sc && now - lastScroll > 400) {
          const r = curBar.getBoundingClientRect(), sr = sc === window ? { top: 0, bottom: innerHeight } : sc.getBoundingClientRect();
          const margin = (sr.bottom - sr.top) * 0.18;
          if (r.top < sr.top + margin || r.bottom > sr.bottom - margin * 1.6) { curBar.scrollIntoView({ block: 'center', behavior: 'smooth' }); lastScroll = now; }
        }
      } else ph?.remove();
    }
    if (curBar && ph) {
      const f = +curBar.dataset.from, t = +curBar.dataset.to;
      ph.style.left = `calc(${((beat - f) / (t - f) * 100).toFixed(2)}% - 1px)`;
      const seg = [...curBar.querySelectorAll('.cc-seg')].find(s => { const cs = +s.dataset.cs; const ch = L.chords.find(c => c.start === cs); return ch && beat >= ch.start && beat < ch.start + ch.beats; });
      if (seg !== curSeg) { curSeg?.classList.remove('on'); curSeg = seg || null; curSeg?.classList.add('on'); }
    }
  }
  return { setBeat, layout: L };
}

// Print-ready HTML document of a chart (admin: "Xuất PDF")
export function chartPrintHtml(song, innerHtml) {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${esc(song.title)} – chord chart</title>
<style>${CHART_CSS}@page{size:A4;margin:14mm}body{margin:0}.cc-bar{break-inside:avoid}.cc-sec{break-inside:avoid}</style></head>
<body>${innerHtml}<script>setTimeout(()=>print(),300)<\/script></body></html>`;
}
