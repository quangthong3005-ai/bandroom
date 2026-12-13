// Sheet rendering: images + PDF (pdf.js, vendored for offline)
import { getBlob, getArrayBuffer } from './sync.js';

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

export async function renderSheets(el, song) {
  releaseSheetUrls();
  el.innerHTML = '';
  const sheets = song.sheets || [];
  if (!sheets.length) {
    el.innerHTML = `<div class="empty"><div class="empty-ico">♪</div>Bài này chưa có sheet.</div>`;
    return;
  }
  const token = (el._tok = Symbol());
  for (const sh of sheets) {
    const type = sh.type || (/\.pdf$/i.test(sh.file) ? 'pdf' : 'image');
    try {
      if (type === 'pdf') {
        const ab = await getArrayBuffer(sh.file);
        if (!ab) throw new Error('missing');
        const pdfjs = await loadPdfJs();
        const doc = await pdfjs.getDocument({ data: ab }).promise;
        for (let i = 1; i <= doc.numPages; i++) {
          if (el._tok !== token) return;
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
        if (el._tok !== token) return;
        const u = URL.createObjectURL(blob); urls.add(u);
        const img = new Image(); img.src = u; img.className = 'sheet-page'; img.alt = song.title; img.decoding = 'async';
        el.appendChild(img);
      }
    } catch (e) {
      if (el._tok !== token) return;
      const d = document.createElement('div');
      d.className = 'empty small';
      d.textContent = navigator.onLine ? 'Không mở được sheet: ' + sh.file.split('/').pop() : 'Sheet chưa tải về máy — cần online để đồng bộ.';
      el.appendChild(d);
    }
  }
}
