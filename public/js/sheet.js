// Sheet rendering: chord chart (native), notation scores (VexFlow), images, PDF (pdf.js). Returns playhead controllers.
import { getBlob, getArrayBuffer, getFileResponse } from './sync.js';
import { renderChart } from './chart.js';
import { loadVexFlow, renderScore, measureCap, timeSigOf, xAtTick, transposeScore, applyLyrics } from './score.js';
import { buildTimeline, barAt } from './theory.js';

let pdfjsReady = null;
function loadPdfJs() {
  if (pdfjsReady) return pdfjsReady;
  pdfjsReady = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/pdfjs/pdf.min.js';
    s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js'; res(window.pdfjsLib); };
    s.onerror = () => { pdfjsReady = null; rej(new Error('pdf.js')); };
    document.head.appendChild(s);
  });
  return pdfjsReady;
}

const urls = new Set();
export function releaseSheetUrls() { urls.forEach(u => URL.revokeObjectURL(u)); urls.clear(); }

// Score playhead: highlight the measure at timeline time t (0 = bar 1 downbeat; follows tempo/meter changes)
function scoreController(box, score, layout, tl, onBarClick) {
  const hl = document.createElement('div'); hl.className = 'score-hl';
  // tap a measure → start from that bar (same handler as the chord chart)
  if (onBarClick) {
    box.classList.add('tappable');
    box.addEventListener('click', (e) => {
      const r = box.getBoundingClientRect(); const sc = layout.scale * (box.clientWidth / (layout.width || box.clientWidth));
      const x = (e.clientX - r.left) / sc, y = (e.clientY - r.top) / sc;
      const m = layout.measures.find(q => x >= q.x && x <= q.x + q.w && y >= q.y - 30 && y <= q.y + q.h + 10); if (!m) return;
      const fb = score.firstBar ?? (score.pickupTicks ? 1 : 0);
      if (m.m < fb - (tl.pickup ? 1 : 0)) { onBarClick(tl.pickup ? 0 : 1, tl.pickup ? tl.pickup.t : 0); return; } // count-in bars → from the top
      if (tl.pickup && m.m === fb - 1) { onBarClick(0, tl.pickup.t); return; }
      const b = tl.bars[m.m - fb]; if (b) onBarClick(b.n, b.t);
    });
  }
  const ph = document.createElement('div'); ph.className = 'score-ph'; hl.appendChild(ph);
  box.appendChild(hl);
  let last = -1, lastScroll = 0;
  return {
    score,
    setTime(t) {
      if (t == null) { hl.style.display = 'none'; last = -1; return; }
      // measure index of bar 1 (after count-in bars / pickup in sheets made from the chord chart)
      const fb = score.firstBar ?? (score.pickupTicks ? 1 : 0);
      const start = tl.pickup ? tl.pickup.t : 0;
      let mi, frac;
      if (t < start - 1e-6) { // before the song: walk back through the sheet's count-in bars
        const b0 = tl.bars[0]; const bd = b0 ? b0.full * b0.beatDur : 2; const back = (start - t) / bd; const k = Math.ceil(back - 1e-9);
        mi = (score.countIn || 0) - k; frac = 1 - (back - (k - 1));
        if (mi < 0) { hl.style.display = 'none'; last = -1; return; }
      } else { const bar = barAt(tl, t); mi = bar.pickup ? fb - 1 : fb + bar.n - 1; frac = (t - bar.t) / bar.dur; }
      const m = layout.measures.find(x => x.m === mi);
      if (!m) { hl.style.display = 'none'; return; }
      const k = box.clientWidth / (layout.width || box.clientWidth);
      const sc = layout.scale * k;
      hl.style.display = 'block';
      hl.style.left = (m.x * sc) + 'px'; hl.style.top = (m.y * sc) + 'px'; hl.style.width = (m.w * sc) + 'px'; hl.style.height = (m.h * sc) + 'px';
      const px = xAtTick(layout, score, mi, Math.max(0, Math.min(1, frac)) * measureCap(score, mi)); // follows the notes, not just the bar
      ph.style.left = ((px ? px.x - m.x : (m.sx - m.x) + (m.x + m.w - m.sx) * frac) * sc) + 'px';
      if (mi !== last) {
        last = mi;
        const now = performance.now(); const r = hl.getBoundingClientRect();
        if (now - lastScroll > 500 && (r.top < Math.max(120, (parseFloat(getComputedStyle(box).getPropertyValue('--mmet-top')) || 0) + 48) || r.bottom > innerHeight - 160)) { hl.scrollIntoView({ block: 'center', behavior: 'smooth' }); lastScroll = now; }
      }
    },
  };
}

export async function renderSheets(el, song, opts = {}) {
  releaseSheetUrls();
  el.innerHTML = '';
  const ctrls = [];
  const token = (el._tok = Symbol());
  const tl = buildTimeline(song);
  const hasChart = !!song.chart?.sections?.length; const hasSheets = !!(song.sheets || []).length;
  const mode = opts.mode === 'sheet' && hasSheets ? 'sheet' : opts.mode === 'chords' && hasChart ? 'chords' : 'all';
  if (hasChart && mode !== 'sheet') {
    const d = document.createElement('div'); el.appendChild(d);
    ctrls.push(renderChart(d, song, { ...(opts.chart || {}), scroller: window }));
  }
  const sheets = mode === 'chords' ? [] : (song.sheets || []);
  if (!sheets.length && !ctrls.length) {
    el.innerHTML = `<div class="empty"><div class="empty-ico">♪</div>Bài này chưa có sheet.</div>`;
    return ctrls;
  }
  for (const sh of sheets) {
    const type = sh.type || (/\.pdf$/i.test(sh.file) ? 'pdf' : /\.json$/i.test(sh.file) ? 'score' : 'image');
    try {
      if (type === 'score') {
        const r = await getFileResponse(sh.file); if (!r) throw new Error('missing');
        let score = await r.json();
        if (opts.chart?.semis || opts.chart?.targetKey || song.key) score = transposeScore(score, opts.chart?.semis || 0, opts.chart?.targetKey || song.key);
        if (opts.lyrics) score = applyLyrics(score, song, opts.lyrics);
        const VF = await loadVexFlow();
        if (el._tok !== token) return ctrls;
        const box = document.createElement('div'); box.className = 'score-box'; el.appendChild(box);
        const inner = document.createElement('div'); box.appendChild(inner);
        const w = Math.max(340, box.clientWidth);
        const scale = w < 600 ? 0.72 : 0.9;
        const layout = renderScore(VF, inner, score, { width: w, scale });
        layout.width = w;
        const svg = inner.querySelector('svg'); if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${w / scale} ${layout.height}`); svg.removeAttribute('width'); svg.removeAttribute('height'); svg.style.width = '100%'; svg.style.height = 'auto';
        ctrls.push(scoreController(box, score, layout, tl, opts.chart?.onBarClick));
      } else if (type === 'pdf') {
        const ab = await getArrayBuffer(sh.file);
        if (!ab) throw new Error('missing');
        const pdfjs = await loadPdfJs();
        const doc = await pdfjs.getDocument({ data: ab }).promise;
        for (let i = 1; i <= doc.numPages; i++) {
          if (el._tok !== token) return ctrls;
          const page = await doc.getPage(i);
          const cssW = Math.max(320, el.clientWidth || 360);
          const scaleBase = cssW / page.getViewport({ scale: 1 }).width;
          const dpr = Math.min(3, (window.devicePixelRatio || 1) * 1.5);
          const vp = page.getViewport({ scale: scaleBase * dpr });
          const cv = document.createElement('canvas');
          cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
          cv.className = 'sheet-page';
          el.appendChild(cv);
          await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
        }
      } else {
        const blob = await getBlob(sh.file);
        if (!blob) throw new Error('missing');
        if (el._tok !== token) return ctrls;
        const u = URL.createObjectURL(blob); urls.add(u);
        const img = new Image(); img.src = u; img.className = 'sheet-page'; img.alt = song.title; img.decoding = 'async';
        el.appendChild(img);
      }
    } catch (e) {
      console.warn(e);
      if (el._tok !== token) return ctrls;
      const d = document.createElement('div');
      d.className = 'empty small';
      d.textContent = navigator.onLine ? 'Không mở được sheet: ' + (sh.title || sh.file.split('/').pop()) : 'Sheet chưa tải về máy — cần online để đồng bộ.';
      el.appendChild(d);
    }
  }
  return ctrls;
}
