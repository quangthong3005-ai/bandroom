// UI language: 'vi' (Vietnamese, English music terms kept) or 'en'. Translates the rendered DOM, so the
// UI code keeps writing Vietnamese and every page/toast/dialog follows the chosen language.
import EN from './i18n-en.js';

export const LANGS = { vi: 'Tiếng Việt', en: 'English' };
export const getLang = () => { try { return localStorage.getItem('br.lang') === 'en' ? 'en' : 'vi'; } catch { return 'vi'; } };
export function setLang(l) { try { localStorage.setItem('br.lang', l === 'en' ? 'en' : 'vi'); } catch {} location.reload(); }

const VI = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
// Vietnamese mode: keep the English names for music/audio terms
const VI_TERMS = [[/ĐẾM VÀO/g, 'COUNT-IN'], [/Đếm vào/g, 'Count-in'], [/đếm vào/g, 'count-in'], [/nửa cung/g, 'semitone'],
  [/Định tuyến cổng ra/g, 'Output routing'], [/Chia phách/g, 'Subdivision'], [/Hoá biểu/g, 'Key signature']];

const lang = getLang();
const exact = new Map(Object.entries(EN.e).map(([k, v]) => [norm(k), v]));
const pats = EN.p.map(([vi, en]) => {
  const parts = norm(vi).split('\u0001').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return { re: new RegExp('^' + parts.join('(.+?)') + '$'), en, n: parts.length - 1, len: vi.length, openL: parts[0] === '', openR: parts[parts.length - 1] === '' };
}).sort((a, b) => b.len - a.len);
const keysByLen = [...exact.keys()].filter(k => k.length >= 3).sort((a, b) => b.length - a.length);
const cache = new Map();
function norm(s) { return String(s).replace(/\s+/g, ' ').trim(); }

function trEN(s) {
  let n = norm(s); if (!n) return s;
  if (/^VD:/.test(n)) { const r = 'e.g. ' + n.slice(3).trim(); if (!VI.test(r)) return keepWs(s, r); }
  if (!VI.test(n)) { const x = exact.get(n); return x == null ? s : keepWs(s, x); }
  if (cache.has(n)) return keepWs(s, cache.get(n));
  let out = exact.get(n);
  if (out == null) for (const p of pats) { const m = p.re.exec(n); if (m && !(p.openL && VI.test(trEN(m[1]))) && !(p.openR && VI.test(trEN(m[m.length - 1])))) { out = p.en.replace(/\{(\d+)\}/g, (_, i) => trEN(m[+i + 1])); break; } }
  if (out == null) for (const k of keysByLen) { // a known phrase followed/preceded by numbers, names…
    if (n.startsWith(k)) { const r = n.slice(k.length), rt = VI.test(r) ? trEN(r) : r; if (!VI.test(rt)) { out = exact.get(k) + (/^\s/.test(r) || !r ? '' : '') + (rt === r ? r : ' ' + norm(rt)); break; } }
    if (n.endsWith(k)) { const l = n.slice(0, -k.length), lt = VI.test(l) ? trEN(l) : l; if (!VI.test(lt)) { out = (lt === l ? l : norm(lt) + ' ') + exact.get(k); break; } }
  }
  if (out == null) out = n;
  else out = out.replace(/\b(\d+(?:[.,]\d+)?)\s+(bar|song|beat|section|second|day|file|output|person|member)\b(?!s)/g, (m, k, w) => (+k.replace(',', '.') === 1 ? m : `${k} ${w}s`));
  cache.set(n, out); return keepWs(s, out);
}
function trVI(s) { if (!/[Đđ]ếm vào|ĐẾM VÀO|nửa cung|Định tuyến|Chia phách|Hoá biểu/.test(s)) return s; let o = s; for (const [re, r] of VI_TERMS) o = o.replace(re, r); return o; }
const keepWs = (src, out) => { const a = /^\s*/.exec(src)[0], b = /\s*$/.exec(src)[0]; return a + out + b; };

/** translate a UI string (toasts, confirms…) into the chosen language */
export const t = (s) => (s == null ? s : lang === 'en' ? trEN(String(s)) : trVI(String(s)));

const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'svg', 'SVG', 'text', 'tspan']);
const ATTRS = ['placeholder', 'title', 'aria-label'];
const skipEl = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentNode) { if (SKIP.has(e.tagName) || e.isContentEditable || e.hasAttribute?.('data-noi18n') || e.namespaceURI === 'http://www.w3.org/2000/svg') return true; } return false; };
function doText(node) { if (!node.nodeValue || skipEl(node.parentNode)) return; const v = t(node.nodeValue); if (v !== node.nodeValue) node.nodeValue = v; }
function doAttrs(el) { if (el.isContentEditable || el.namespaceURI === 'http://www.w3.org/2000/svg' || el.hasAttribute('data-noi18n') || skipEl(el.parentNode)) return; for (const a of ATTRS) { const v = el.getAttribute(a); if (v) { const w = t(v); if (w !== v) el.setAttribute(a, w); } } }
function walk(root) {
  if (root.nodeType === 3) return doText(root);
  if (root.nodeType !== 1) return;
  if (skipEl(root)) { if (/^(TEXTAREA|INPUT)$/.test(root.tagName)) doAttrs(root); return; } // a textarea added on its own still gets its placeholder/aria-label translated
  doAttrs(root); root.querySelectorAll?.('[placeholder],[title],[aria-label]').forEach(doAttrs);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) doText(n);
}

export function startI18n() {
  document.documentElement.lang = lang;
  if (lang === 'en') document.title = t(document.title);
  walk(document.body);
  new MutationObserver((ms) => { for (const m of ms) {
    if (m.type === 'characterData') doText(m.target);
    else if (m.type === 'attributes') doAttrs(m.target);
    else m.addedNodes.forEach(walk);
  } }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  for (const f of ['alert', 'confirm', 'prompt']) { const orig = window[f].bind(window); window[f] = (msg, ...r) => orig(t(msg), ...r); }
}
