// Sheet rendering: chord chart (native), notation scores (VexFlow), images, PDF (pdf.js). Returns playhead controllers.
import { getBlob, getArrayBuffer, getFileResponse } from './sync.js';
import { renderChart } from './chart.js';
import { loadVexFlow, renderScore, measureCap, timeSigOf } from './score.js';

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

// Score playhead: highlight measure for an absolute beat (beat 0 = bar 1 downbeat, negative = pickup)
function scoreController(box, score, layout, bpb) {
  const hl = document.createElement('div'); hl.className = 'score-hl';
  const ph = document.createElement('div'); ph.className = 'score-ph'; hl.appendChild(ph);
  box.appendChild(hl);
  const capBeats = (mi) => measureCap(score, mi) / (1920 / timeSigOf(score).unit);
  const pickupBeats = score.pickupTicks ? capBeats(0) : 0;
  let last = -1, lastScroll = 0;
  return {
    setBeat(beat) {
      if (beat == null) { hl.style.display = 'none'; last = -1; return; }
      let mi, frac;
      if (pickupBeats) {
        if (beat < 0) { mi = 0; frac = (beat + pickupBeats) / pickupBeats; }
        else { mi = 1 + Math.floor(beat / bpb); frac = (beat % bpb) / bpb; }
      } else { mi = Math.floor(beat / bpb); frac = (beat - mi * bpb) / bpb; }
      const m = layout.measures.find(x => x.m === mi);
      if (!m) { hl.style.display = 'none'; return; }
      const k = box.clientWidth / (layout.width || box.clientWidth);
      const sc = layout.scale * k;
      hl.style.display = 'block';
      hl.style.left = (m.x * sc) + 'px'; hl.style.top = (m.y * sc) + 'px'; hl.style.width = (m.w * sc) + 'px'; hl.style.height = (m.h * sc) + 'px';
      const inner = ((m.sx - m.x) + (m.x + m.w - m.sx) * Math.max(0, Math.min(1, frac))) * sc;
      ph.style.left = inner + 'px';
      if (mi !== last) {
        last = mi;
        const now = performance.now();
        const r = hl.getBoundingClientRect();
        if (now - lastScroll > 500 && (r.top < 120 || r.bottom > innerHeight - 160)) { hl.scrollIntoView({ block: 'center', behavior: 'smooth' }); lastScroll = now; }
      }
    },
  };
}

export async function renderSheets(el, song, opts = {}) {
  releaseSheetUrls();
  el.innerHTML = '';
  const ctrls = [];
  const token = (el._tok = Symbol());
  const bpb = timeSigOf({ timeSig: song.timeSig }).beats;
  if (song.chart && (song.chart.sections?.length)) {
    const d = document.createElement('div'); el.appendChild(d);
    ctrls.push(renderChart(d, song, { ...(opts.chart || {}), scroller: window }));
  }
  const sheets = song.sheets || [];
  if (!sheets.length && !ctrls.length) {
    el.innerHTML = `<div class="empty"><div class="empty-ico">♪</div>Bài này chưa có sheet.</div>`;
    return ctrls;
  }
  for (const sh of sheets) {
    const type = sh.type || (/\.pdf$/i.test(sh.file) ? 'pdf' : /\.json$/i.test(sh.file) ? 'score' : 'image');
    try {
      if (type === 'score') {
        const r = await getFileResponse(sh.file); if (!r) throw new Error('missing');
        const score = await r.json();
        const VF = await loadVexFlow();
        if (el._tok !== token) return ctrls;
        const box = document.createElement('div'); box.className = 'score-box'; el.appendChild(box);
        const inner = document.createElement('div'); box.appendChild(inner);
        const w = Math.max(340, box.clientWidth);
        const scale = w < 600 ? 0.72 : 0.9;
        const layout = renderScore(VF, inner, score, { width: w, scale });
        layout.width = w;
        const svg = inner.querySelector('svg'); if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${w / scale} ${layout.height}`); svg.removeAttribute('width'); svg.removeAttribute('height'); svg.style.width = '100%'; svg.style.height = 'auto';
        ctrls.push(scoreController(box, score, layout, bpb));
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
