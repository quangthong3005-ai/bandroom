#!/usr/bin/env python3
"""BandRoom QA crawler — clicks through every button / link / select / input of the member app and Admin.

  PORT=8796 node admin/server.mjs        (in another shell)
  python3 tools/qa-crawl.py [--base http://127.0.0.1:8796] [--only member|admin] [--quick] [--json out.json]

For every page state it records:
  * page errors, console errors, unhandled promise rejections (always fatal)
  * layout: horizontal page overflow, elements past the viewport edge, text cut off (overflow hidden without ellipsis),
    controls covered by another element (fixed bars, overlaps) at the top and at the bottom of the page
  * i18n: Vietnamese UI text left in English mode (song/setlist content from the library is ignored)
  * a11y basics: controls without an accessible name (icon buttons), inputs without a label
  * dead controls: a click/change that changes nothing (DOM, URL, storage, network, audio, dialogs, clipboard…)
  * slow interactions: long tasks / event timing > 100 ms right after an interaction

Layout / i18n / a11y are scanned in 8 combinations (phone 390x844 + desktop 1280x900, light + dark, VI + EN);
every control is clicked (each from a fresh page) on phone-VI-light and desktop-EN-dark (--quick: phone only).
Admin: /api/publish and /api/update are stubbed in the browser (never git push / pull); confirm() dialogs are
dismissed (nothing is deleted); prompt() is dismissed. Admin edits do write public/content — restore it afterwards
(git checkout -- public/content && git clean -fdq public/content).
Exit code 1 on any page/console error or 'fail'-level finding."""
import argparse, json, re, sys, time, glob, os
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
ap = argparse.ArgumentParser()
ap.add_argument('--base', default='http://127.0.0.1:8796')
ap.add_argument('--only', choices=['member', 'admin'])
ap.add_argument('--quick', action='store_true', help='click crawl only on phone/VI/light')
ap.add_argument('--click', help='comma list of combos to click-crawl, e.g. phone-light-vi,desktop-dark-en (default both)')
ap.add_argument('--no-click', action='store_true', help='only scan page states (layout/i18n/a11y)')
ap.add_argument('--per-sig', type=int, default=2, help='click at most N controls of the same kind per page')
ap.add_argument('--route', action='append', help='only routes whose name contains this (repeatable)')
ap.add_argument('--json')
ap.add_argument('-v', '--verbose', action='store_true')
A = ap.parse_args()
B = A.base.rstrip('/')

VI_RE = re.compile(r'[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]', re.I)

# ---------- library content (song titles, lyrics, notes… are user data, not UI) ----------
def corpus():
    out = []
    def walk(x):
        if isinstance(x, str): out.append(re.sub(r'\s+', ' ', x).strip())
        elif isinstance(x, dict): [walk(v) for v in x.values()]
        elif isinstance(x, list): [walk(v) for v in x]
    for f in [ROOT / 'public/content/library.json', *glob.glob(str(ROOT / 'public/content/songs/*/song.json'))]:
        try: walk(json.loads(Path(f).read_text()))
        except Exception: pass
    return '\n'.join(out)
CORPUS = corpus()

INIT = r"""(() => {
  const q = window.__qa = { lt: [], ev: [], fx: 0, fxWhat: [], errs: [] };
  const fx = (w) => { q.fx++; if (q.fxWhat.length < 20) q.fxWhat.push(w); };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) q.lt.push({ s: e.startTime, d: e.duration }); }).observe({ type: 'longtask', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.duration > 100) q.ev.push({ s: e.startTime, d: e.duration, n: e.name }); }).observe({ type: 'event', durationThreshold: 104, buffered: true }); } catch {}
  addEventListener('unhandledrejection', (e) => { q.errs.push('unhandledrejection: ' + (e.reason && (e.reason.stack || e.reason.message) || e.reason)); });
  const wrap = (o, k, w) => { try { const f = o[k]; if (typeof f !== 'function') return; o[k] = function (...a) { fx(w); return f.apply(this, a); }; } catch {} };
  for (const C of ['AudioBufferSourceNode', 'OscillatorNode', 'ConstantSourceNode']) if (window[C]) wrap(window[C].prototype, 'start', 'audio');
  if (window.HTMLMediaElement) { wrap(HTMLMediaElement.prototype, 'play', 'media'); wrap(HTMLMediaElement.prototype, 'pause', 'media'); }
  if (window.AudioContext) { wrap(AudioContext.prototype, 'resume', 'audio'); wrap(AudioContext.prototype, 'suspend', 'audio'); }
  wrap(window, 'open', 'window.open'); wrap(window, 'print', 'print'); wrap(Element.prototype, 'requestFullscreen', 'fullscreen');
  wrap(Element.prototype, 'scrollIntoView', 'scroll'); wrap(window, 'scrollTo', 'scroll'); wrap(window, 'scrollBy', 'scroll'); wrap(Element.prototype, 'scrollTo', 'scroll'); wrap(Element.prototype, 'scrollBy', 'scroll');
  if (window.HTMLDialogElement) { wrap(HTMLDialogElement.prototype, 'showModal', 'dialog'); wrap(HTMLDialogElement.prototype, 'close', 'dialog'); }
  wrap(HTMLInputElement.prototype, 'click', 'file-picker'); wrap(HTMLElement.prototype, 'focus', 'focus');
  try { if (navigator.clipboard) { wrap(navigator.clipboard, 'writeText', 'clipboard'); wrap(navigator.clipboard, 'write', 'clipboard'); } } catch {}
  try { if (navigator.share) wrap(navigator, 'share', 'share'); } catch {}
  wrap(URL, 'createObjectURL', 'blob');
  const ls = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (this.getItem(k) !== String(v)) fx('storage:' + k); return ls.call(this, k, v); };
  const lr = Storage.prototype.removeItem; Storage.prototype.removeItem = function (k) { if (this.getItem(k) != null) fx('storage-:' + k); return lr.call(this, k); };
  const of = window.fetch; window.fetch = function (...a) { fx('fetch'); return of.apply(this, a); };
  const ox = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function (...a) { fx('xhr'); return ox.apply(this, a); };
  if (window.WebSocket) { const os = WebSocket.prototype.send; WebSocket.prototype.send = function (...a) { fx('ws'); return os.apply(this, a); }; }
  if (window.speechSynthesis) wrap(speechSynthesis, 'speak', 'speech');
  if (navigator.vibrate) wrap(navigator, 'vibrate', 'vibrate');
})();"""

# controls on the page: [{key, sig, desc, kind}] — key = sig + ordinal (stable across reloads of the same state)
ENUM = r"""([perSig, want]) => {
  const vis = (el) => { const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false; } return !el.closest('[inert]') && !el.disabled && !el.closest('fieldset[disabled]'); };
  const SEL = 'a[href],button,select,input,textarea,[role=button],[role=tab],[role=switch],[role=checkbox],[data-act],[tabindex]:not([tabindex="-1"]),summary,[contenteditable=""],[contenteditable=true]';
  const set = new Set(document.querySelectorAll(SEL));
  // delegated click targets: topmost element showing a pointer cursor
  for (const el of document.querySelectorAll('body *')) { if (set.has(el) || el.closest('svg') && el.tagName !== 'svg') continue; const cs = getComputedStyle(el); if (cs.cursor !== 'pointer') continue; const p = el.parentElement; if (p && getComputedStyle(p).cursor === 'pointer') continue; if (el.closest(SEL)) continue; set.add(el); }
  const out = []; const count = {};
  const attrs = (el) => [...el.attributes].filter(a => a.name.startsWith('data-') || a.name === 'id' || a.name === 'name' || a.name === 'type' || a.name === 'role').map(a => a.name === 'id' && /\d{3,}/.test(a.value) ? 'id' : a.name + (/^(data-(act|mm|vm|tr|sx|side|side|nd|mk|rm|sh|pick|seg|mode|tab|ip|ed|k|op|lv|f|x|q|v|i|z|act2|cmd|tool|dur|acc|st|ins|staff|art|dot|mix|sl|cf|c|t|a)|id|name|type|role)$/.test(a.name) && a.value.length < 24 ? '=' + a.value : '')).join(',');
  const cls = (el) => [...el.classList].filter(c => !/^(on|active|sel|spin|show|open|cur|hot|now|playing|dim|hl|ok)$/.test(c)).slice(0, 3).join('.');
  const label = (el) => (el.getAttribute('aria-label') || el.getAttribute('title') || el.placeholder || el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  for (const el of set) {
    if (!vis(el)) continue;
    if (el.matches('input[type=hidden]')) continue;
    const scope = el.closest('#sheet, #ed-prev, #chprev, .cc, #songrows, #list, #plist, #items, .rows') ? (el.closest('#sheet, #ed-prev, #chprev, .cc, #songrows, #list, #plist, #items, .rows').id || 'rows') + '>' : '';
    const sig = scope + el.tagName.toLowerCase() + (cls(el) ? '.' + cls(el) : '') + '[' + attrs(el) + ']' + (scope ? '' : '{' + label(el).replace(/\d+/g, '#').slice(0, 24) + '}');
    count[sig] = (count[sig] || 0) + 1;
    const k = el.tagName === 'SELECT' ? 'select' : el.tagName === 'TEXTAREA' || el.isContentEditable ? 'text' : el.tagName === 'INPUT' ? (['checkbox', 'radio'].includes(el.type) ? 'check' : el.type === 'range' ? 'range' : el.type === 'file' ? 'file' : ['button', 'submit', 'reset'].includes(el.type) ? 'click' : el.type === 'color' ? 'skip' : 'text') : el.tagName === 'A' && el.target === '_blank' ? 'extlink' : 'click';
    if (want && sig + '#' + count[sig] === want) { window.__qaEl = el; return true; }
    if (count[sig] > perSig) continue;
    out.push({ key: sig + '#' + count[sig], sig, desc: el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (cls(el) ? '.' + cls(el) : '') + ' "' + label(el) + '"', kind: k });
  }
  return want ? false : out;
}"""

SNAP = r"""() => { const h = (s) => { let x = 0; for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) | 0; return x; };
  const vals = [...document.querySelectorAll('input,select,textarea')].map(e => e.type === 'checkbox' || e.type === 'radio' ? e.checked : e.value).join('\u0001');
  return { u: location.href, h: h(document.documentElement.outerHTML), v: h(vals), fx: window.__qa.fx, sy: Math.round(scrollY), fs: !!document.fullscreenElement, ae: document.activeElement && document.activeElement.outerHTML.slice(0, 80) }; }"""

LAYOUT = r"""([lang, pos]) => {
  const W = innerWidth, H = innerHeight; const issues = [];
  const VI = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
  const vis = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity < 0.05) return false; } return true; };
  const name = (el) => { let s = el.tagName.toLowerCase(); if (el.id) s += '#' + el.id; const c = [...el.classList].slice(0, 2).join('.'); if (c) s += '.' + c; const t = (el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 30); return s + (t ? ' "' + t + '"' : ''); };
  const path = (el) => { const a = []; for (let e = el; e && e !== document.body && a.length < 4; e = e.parentElement) a.unshift(e.tagName.toLowerCase() + (e.id ? '#' + e.id : e.classList[0] ? '.' + e.classList[0] : '')); return a.join('>'); };
  const transient = (el) => !!el.closest('#toast, #syncbar, .toast, #lockt, [data-qa-ignore]');
  if (document.documentElement.scrollWidth > W + 1) issues.push(['layout', 'page scrolls sideways: scrollWidth ' + document.documentElement.scrollWidth + ' > ' + W]);
  const clipAnc = (el) => { for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.overflowX !== 'visible' || cs.position === 'fixed' && e !== el) return e; } return null; };
  const all = [...document.body.querySelectorAll('*')].filter(e => !e.closest('svg') || e.tagName === 'svg');
  const leafText = (el) => [...el.childNodes].some(n => n.nodeType === 3 && n.nodeValue.trim());
  const ctl = 'a[href],button,select,input:not([type=hidden]),textarea,[role=button],[data-act]';
  let n = 0;
  for (const el of all) {
    if (n > 40) break;
    if (transient(el) || !vis(el)) continue;
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    const interesting = leafText(el) || el.matches(ctl);
    if (!interesting) continue;
    // past the viewport edge, not inside a scroll/clip container
    if ((r.right > W + 2 || r.left < -2) && !clipAnc(el) && cs.position !== 'fixed') { issues.push(['layout', 'off-screen (x ' + Math.round(r.left) + '..' + Math.round(r.right) + ' of ' + W + '): ' + path(el) + ' ' + name(el)]); n++; continue; }
    // clipped by an overflow:hidden ancestor (not a scroller)
    const anc = clipAnc(el);
    if (anc) { const ac = getComputedStyle(anc); const ar = anc.getBoundingClientRect();
      if ((ac.overflowX === 'hidden' || ac.overflowX === 'clip') && (r.right > ar.right + 2 || r.left < ar.left - 2) && r.width < ar.width * 3 && !/ellipsis/.test(ac.textOverflow)) { issues.push(['layout', 'cut off by ' + name(anc).slice(0, 40) + ': ' + path(el) + ' ' + name(el)]); n++; continue; } }
    // own text overflowing its box
    if (leafText(el) && (cs.overflowX === 'hidden' || cs.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 2 && !/ellipsis/.test(cs.textOverflow)) { issues.push(['layout', 'text clipped (' + el.scrollWidth + ' > ' + el.clientWidth + '): ' + path(el) + ' ' + name(el)]); n++; continue; }
    if (leafText(el) && (cs.overflowY === 'hidden' || cs.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 3 && cs.webkitLineClamp === 'none' && el.clientHeight > 0) { issues.push(['layout', 'text clipped vertically (' + el.scrollHeight + ' > ' + el.clientHeight + '): ' + path(el) + ' ' + name(el)]); n++; continue; }
  }
  // controls covered by something else (fixed bars, overlapping elements) — checked at this scroll position
  const covered = [];
  for (const el of document.querySelectorAll(ctl)) {
    if (transient(el) || !vis(el) || el.closest('[aria-hidden=true]')) continue;
    const r = el.getBoundingClientRect(); if (r.top < 0 || r.bottom > H || r.left < 0 || r.right > W || r.width < 4 || r.height < 4) continue;
    const pts = [[r.left + r.width / 2, r.top + r.height / 2]];
    for (const [x, y] of pts) { const t = document.elementFromPoint(x, y); if (!t || el.contains(t) || t.contains(el) || transient(t)) continue;
      if (el.tagName === 'INPUT' && el.labels && [...el.labels].some(l => l.contains(t))) continue;
      const lab = t.closest('label'); if (lab && (lab.contains(el) || lab.control === el)) continue;
      let fa = null; for (let e = t; e && e.nodeType === 1; e = e.parentElement) { const p = getComputedStyle(e).position; if (p === 'fixed' || p === 'sticky') { fa = e; break; } }
      if (fa && fa.contains(el)) continue;
      if (fa) { const fr = fa.getBoundingClientRect(); if (fr.width * fr.height > W * H * 0.8 || fa.matches('dialog[open], .modal, .se, .sheet-modal, #breakov')) continue; // a modal over the page
        if (pos === 'top' && y > H / 2) continue; if (pos === 'bottom' && y < H / 2) continue; if (pos === 'mid') continue; } // reachable by scrolling
      covered.push('covered by ' + path(t) + ': ' + path(el) + ' ' + name(el)); }
  }
  for (const c of covered.slice(0, 25)) issues.push(['layout', c]);
  // song page: the Hợp âm · Sheet · Lời switcher stays pinned under the header (and the mini metronome right under it)
  if (document.body.dataset.view === 'song' && scrollY > 200) { const tb = document.querySelector('#view .sheet-tools'), hb = document.querySelector('#view .bar');
    if (tb && hb && vis(tb)) { const tr = tb.getBoundingClientRect(), hr = hb.getBoundingClientRect(); if (tr.top < hr.bottom - 1 || tr.top > hr.bottom + 14) issues.push(['layout', 'view switcher not pinned under the header (top ' + Math.round(tr.top) + ', header bottom ' + Math.round(hr.bottom) + ')']);
      const mm = document.querySelector('#mmet'); if (mm && vis(mm)) { const mr = mm.getBoundingClientRect(); if (mr.top < tr.bottom - 1 || mr.top > tr.bottom + 14) issues.push(['layout', 'mini metronome not right under the view switcher (top ' + Math.round(mr.top) + ', switcher bottom ' + Math.round(tr.bottom) + ')']); } } }
  // a11y: accessible names
  for (const el of document.querySelectorAll('button, a[href], [role=button], select, input:not([type=hidden]), textarea')) {
    if (!vis(el) || transient(el)) continue;
    const aria = (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('title') || '').trim();
    if (el.matches('select, input, textarea')) {
      if (['button', 'submit'].includes(el.type) && (el.value || aria)) continue;
      const lab = (el.labels && [...el.labels].map(l => l.innerText).join(' ').trim()) || '';
      if (!aria && !lab && !el.placeholder) issues.push(['a11y', 'input without label: ' + path(el) + ' ' + name(el)]);
      continue;
    }
    const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(); // textContent: rows skipped by content-visibility have no innerText
    const imgAlt = [...el.querySelectorAll('img[alt]')].map(i => i.alt).join('');
    if (!aria && !/[\p{L}\p{N}]/u.test(txt + imgAlt)) issues.push(['a11y', 'control without accessible name' + (txt ? ' (only "' + txt.slice(0, 8) + '")' : '') + ': ' + path(el)]);
  }
  // i18n: Vietnamese UI text left in English mode
  if (lang === 'en') {
    const seen = new Set();
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let t;
    while ((t = w.nextNode())) { const s = t.nodeValue.replace(/\s+/g, ' ').trim(); if (!s || !VI.test(s) || seen.has(s)) continue; const p = t.parentElement; if (!p || p.closest('script,style,textarea,[contenteditable],svg,[data-noi18n]') || !vis(p)) continue; seen.add(s); issues.push(['i18n', s.slice(0, 90) + '   @' + path(p)]); }
    for (const el of document.querySelectorAll('[placeholder],[title],[aria-label]')) { if (el.closest('[data-noi18n]')) continue; for (const a of ['placeholder', 'title', 'aria-label']) { const v = el.getAttribute(a); if (v && VI.test(v) && !seen.has(v)) { seen.add(v); issues.push(['i18n', a + '="' + v.slice(0, 80) + '"   @' + path(el)]); } } }
    for (const o of document.querySelectorAll('option')) { const s = o.textContent.trim(); if (VI.test(s) && !seen.has(s) && !o.closest('[data-noi18n]')) { seen.add(s); issues.push(['i18n', 'option "' + s.slice(0, 60) + '"   @' + path(o.parentElement)]); } }
  }
  return issues;
}"""

# open a LAN show as Leader (live server inside admin/server.mjs), then go to a page
LIVE_LEAD = """async () => { const sl = (ms) => new Promise(r => setTimeout(r, ms));
  if (!document.body.classList.contains('live-on')) { location.hash = '#/sync';
    for (let i = 0; i < 40 && !document.querySelector('[data-sx="leadlan"]:not([disabled])'); i++) await sl(150);
    document.querySelector('[data-sx="leadlan"]')?.click();
    for (let i = 0; i < 40 && !document.body.classList.contains('live-on'); i++) await sl(150); }
  location.hash = '__TO__'; await sl(900); }"""

findings = {}   # (cat, msg) -> set(where)
errors = []
stats = {'states': 0, 'clicks': 0}

def add(cat, msg, where):
    if cat == 'i18n':
        s = msg.split('   @')[0]; core = re.sub(r'^(placeholder|title|aria-label)="|"$|^option "', '', s).strip().rstrip('"')
        if core and (core in CORPUS or all(part.strip() in CORPUS for part in re.split(r'\s*[·•—|:]\s*', core) if part.strip() and VI_RE.search(part))): return
        # Vietnamese words that come from song content (section names like "Chorus lần 2", titles…) inside translated UI text
        w = core.split()
        if all(' '.join(w[max(0, i - 1):i + 2]) in CORPUS or ' '.join(w[max(0, i - 1):i + 1]) in CORPUS or ' '.join(w[i:i + 2]) in CORPUS for i, x in enumerate(w) if VI_RE.search(x)): return
    findings.setdefault((cat, msg), set()).add(where)

def attach(pg, tag, errs):
    pg.on('pageerror', lambda e: errs.append(f'{tag}: pageerror: {e}'))
    def con(m):
        if m.type != 'error': return
        t = m.text
        if 'Failed to load resource' in t and ('supabase' in t or '404' in t and 'favicon' in t): return
        if 'supabase.co' in t or 'ERR_TUNNEL_CONNECTION_FAILED' in t or '0.peerjs.com' in t: return  # internet services are blocked in CI sandboxes
        errs.append(f'{tag}: console: {t[:300]}')
    pg.on('console', con)
    pg.on('dialog', lambda d: (d.dismiss() if d.type in ('confirm', 'prompt', 'beforeunload') else d.accept()))

def settle(pg, ms=350):
    try: pg.wait_for_function("document.querySelector('#view, #main') && document.querySelector('#view, #main').children.length > 0", timeout=15000)
    except Exception: pass
    pg.wait_for_timeout(ms)

def scan(pg, lang, where):
    stats['states'] += 1
    for pos in ('top', 'bottom'):
        if pos == 'bottom':
            h = 0
            for _ in range(12): # lists render more rows as you scroll: go until the page stops growing
                h2 = pg.evaluate("() => { const m = Math.max(document.documentElement.scrollHeight - innerHeight, 0); scrollTo(0, m); return m; }")
                if h2 == h: break
                h = h2; pg.wait_for_timeout(150)
            if not h: break
            pg.wait_for_timeout(120)
        try: res = pg.evaluate(LAYOUT, [lang, pos])
        except Exception as e: res = [['crawler', f'scan failed: {e}']]
        for cat, msg in res:
            if pos == 'bottom' and cat in ('i18n', 'a11y'): continue
            add(cat, msg, where + ('' if pos == 'top' else ' (scrolled to bottom)'))
    pg.evaluate("scrollTo(0, 0)")

def errs_from_page(pg, where):
    try:
        for e in pg.evaluate("window.__qa ? window.__qa.errs.splice(0) : []"): errors.append(f'{where}: {e}')
    except Exception: pass

def do_action(pg, item):
    k = item['kind']
    h = pg.evaluate_handle("window.__qaEl")
    el = h.as_element()
    if k == 'extlink':
        href = el.get_attribute('href') or ''
        return 'ext ' + href, bool(href)
    if k == 'select':
        n = pg.evaluate("(el) => { const o = [...el.options].findIndex((o, i) => i !== el.selectedIndex && !o.disabled); if (o < 0) return -1; el.selectedIndex = o; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return o; }", el)
        return f'select #{n}', None
    if k == 'range':
        pg.evaluate("(el) => { const mn = +el.min || 0, mx = el.max === '' ? 100 : +el.max; el.value = String(+el.value > (mn + mx) / 2 ? mn + (mx - mn) * 0.25 : mn + (mx - mn) * 0.75); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }", el)
        return 'range', None
    if k == 'file':
        return 'file input (skipped)', True
    if k == 'skip':
        return 'skipped', True
    if k == 'text':
        typ = el.get_attribute('type') or ''
        val = '7' if typ == 'number' else '2026-12-31' if typ == 'date' else '20:30' if typ == 'time' else 'Am G' if el.evaluate("e => !!e.closest('#cheditor, .chart-ed, .cc, #ed-chart')") else 'qa test'
        try:
            el.click(timeout=2000)
            if typ in ('date', 'time'): el.fill(val)
            else:
                el.press('Control+a'); el.type(val, delay=5); el.press('Enter')
        except Exception as e: return f'type failed: {str(e)[:80]}', None
        return 'type', True
    # click / check
    try: el.click(timeout=2500)
    except Exception as e:
        msg = str(e).split('\n')[0][:120]
        try: el.click(timeout=1500, force=True); return 'click (forced: ' + msg + ')', 'forced'
        except Exception: return 'click failed: ' + msg, False
    return 'click', None

def crawl_state(br, ctxopts, url, setup, lang, where, click, routes_seen, is_admin=False):
    """open url (fresh page), scan it, then click each control from a fresh page"""
    ctx = br.new_context(**ctxopts)
    ctx.add_init_script(INIT)
    if is_admin:
        ctx.route('**/api/publish', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'ok': True, 'committed': False, 'log': ['(qa-crawl) publish stubbed — no git push']})))
        ctx.route('**/api/update', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'ok': False, 'log': '(qa-crawl) update stubbed'})))
    errs = []
    def page():
        pg = ctx.new_page(); attach(pg, where, errs)
        return pg
    pg = page()
    pg.goto(B + url); settle(pg, 600)
    if setup: pg.evaluate(setup); pg.wait_for_timeout(700)
    # sanity: the view rendered something
    ls = pg.evaluate("JSON.stringify(Object.assign({}, localStorage))")
    scan(pg, lang, where)
    errs_from_page(pg, where)
    items = pg.evaluate(ENUM, [A.per_sig, None]) if click else []
    pg.close()
    for it in items:
        stats['clicks'] += 1
        pg = page()
        try:
            pg.add_init_script("if (location.protocol.startsWith('http') && !sessionStorage.getItem('qa.init')) { sessionStorage.setItem('qa.init', '1'); const o = " + ls + "; localStorage.clear(); for (const k in o) localStorage.setItem(k, o[k]); }")
            pg.goto(B + url); settle(pg, 450)
            if setup: pg.evaluate(setup); pg.wait_for_timeout(700)
            ok = pg.evaluate(ENUM, [10**6, it['key']])
            if not ok:
                if A.verbose: print('  (gone)', it['desc'])
                continue
            pg.evaluate("window.__qa.fx = 0; window.__qa.fxWhat = []")
            pg.evaluate("window.__qaEl.scrollIntoView({ block: 'center' })")
            pg.wait_for_timeout(60)
            before = pg.evaluate(SNAP); t0 = pg.evaluate("performance.now()")
            reqs = []; pg.on('request', lambda r: reqs.append(r.url))
            dl = []; pg.on('download', lambda d: dl.append(d)); pops = []; pg.on('popup', lambda p: pops.append(p))
            dlg_before = len(errs)
            what, eff = do_action(pg, it)
            pg.wait_for_timeout(500)
            try:
                after = pg.evaluate(SNAP)
                q = pg.evaluate("window.__qa")
            except Exception:
                after = {'u': 'navigated'}; q = {'fx': 1, 'lt': [], 'ev': [], 'fxWhat': ['navigated']}
            changed = before != after or q.get('fx') or reqs or dl or pops
            label = f"{where} :: {it['desc']}"
            if eff is False: add('dead', f'cannot click: {what}', label)
            elif eff is None and not changed: add('dead', 'no visible effect: ' + it['desc'] + f' [{what}]', where)
            slow = [x for x in q.get('lt', []) if x['s'] >= t0 - 5 and x['d'] > 100]
            slowev = [x for x in q.get('ev', []) if x['s'] >= t0 - 5]
            if slow or slowev:
                d = max([x['d'] for x in slow] + [x['d'] for x in slowev])
                add('slow', f"{it['desc']}: {round(d)} ms after {what}", where)
            if A.verbose: print(f"  {it['kind']:7} {it['desc'][:70]:70} {what[:30]:30} {'chg' if changed else 'NO-EFFECT'} {q.get('fxWhat', [])[:3]}")
            # new state after a navigation/dialog: scan it too (cheap)
            if after.get('u') not in (before.get('u'), 'navigated') and after.get('u') not in routes_seen:
                routes_seen.add(after['u']); scan(pg, lang, f"{where} → {after['u'].replace(B, '')}")
            elif changed and it['kind'] in ('click', 'check', 'select'):
                now_lang = pg.evaluate("localStorage.getItem('br.lang') === 'en' ? 'en' : 'vi'")  # the language picker itself switches VI/EN
                for cat, msg in pg.evaluate(LAYOUT, [now_lang, 'mid']):
                    if cat in ('layout', 'i18n'): add(cat, msg, f"{where} after {it['desc'][:50]}")
            errs_from_page(pg, label)
            for p in pops:
                try: p.close()
                except Exception: pass
        except Exception as e:
            add('crawler', f"{it['desc']}: {str(e).splitlines()[0][:160]}", where)
        finally:
            n = len(errs)
            if n:
                for e in errs: errors.append(e + f"   [after {it['desc']}]")
                errs.clear()
            try: pg.close()
            except Exception: pass
    for e in errs: errors.append(e)
    ctx.close()

COMBOS = [(vp, th, lg) for vp in ('phone', 'desktop') for th in ('light', 'dark') for lg in ('vi', 'en')]
VP = {'phone': {'viewport': {'width': 390, 'height': 844}, 'is_mobile': True, 'has_touch': True, 'device_scale_factor': 2},
      'desktop': {'viewport': {'width': 1280, 'height': 900}}}
CLICK = {('phone', 'light', 'vi'), ('desktop', 'dark', 'en')} if not A.quick else {('phone', 'light', 'vi')}
if A.click: CLICK = {tuple(c.split('-')) for c in A.click.split(',')}
if A.no_click: CLICK = set()

def want(name): return not A.route or any(r in name for r in A.route)

with sync_playwright() as p:
    br = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    t_start = time.time()
    if A.only != 'admin':
        # one context syncs the library so every later context loads it from the server quickly
        lib = json.loads((ROOT / 'public/content/library.json').read_text())
        sl = lib['setlists'][0]['id'] if lib.get('setlists') else ''
        songs = lib['songs']
        withchart = next((s['id'] for s in songs if s.get('chart')), songs[0]['id'])
        withscore = next((s['id'] for s in songs if any('scores/' in f for f in lib.get('files', {}) if f.startswith('songs/' + s['id'] + '/'))), withchart)
        sixeight = next((s['id'] for s in songs if s.get('timeSig') == '6/8' and s.get('chart')), withchart)
        sl_first = next((it['songId'] for it in lib['setlists'][0]['items'] if it.get('songId')), withchart) if sl else withchart
        nochart = next((s['id'] for s in songs if not s.get('chart')), withchart)
        ROUTES = [('setlists', '#/setlists', ''), ('setlist', f'#/setlist/{sl}', ''), ('songs', '#/songs', ''),
                  ('song-chords', f'#/song/{withscore}', "localStorage.setItem('br.viewmode','chords')"),
                  ('song-sheet', f'#/song/{withscore}', "localStorage.setItem('br.viewmode','sheet')"),
                  ('song-lyrics', f'#/song/{withscore}', "localStorage.setItem('br.viewmode','lyrics')"),
                  ('song-6/8', f'#/song/{sixeight}', "localStorage.setItem('br.viewmode','chords')"),
                  ('song-nochart', f'#/song/{nochart}', ''),
                  ('song-in-setlist', f'#/song/{sl_first}?sl={sl}&i=0', "localStorage.setItem('br.viewmode','chords')"),
                  ('song-live-leader', f'#/song/{sl_first}?sl={sl}&i=0', LIVE_LEAD.replace('__TO__', f'#/song/{sl_first}?sl={sl}&i=0')),
                  ('setlist-live-leader', f'#/setlist/{sl}', LIVE_LEAD.replace('__TO__', f'#/setlist/{sl}')),
                  ('sync-live-leader', '#/sync', LIVE_LEAD.replace('__TO__', '#/sync')),
                  ('metronome', '#/metronome', ''), ('settings', '#/settings', ''),
                  ('settings-editor', '#/settings', "localStorage.setItem('br.cloud.code','qa-code'); localStorage.setItem('br.cloud.name','QA')"),
                  ('sync', '#/sync', ''),
                  ('live-perf', f'#/live/{sl}/0', ''),
                  ('edit', f'#/edit/{withchart}', "localStorage.setItem('br.cloud.code','qa-code'); localStorage.setItem('br.cloud.name','QA')"),
                  ('edit-new', '#/edit/new', "localStorage.setItem('br.cloud.code','qa-code'); localStorage.setItem('br.cloud.name','QA')")]
        # prime: first sync into a persistent-ish state per context is needed (IndexedDB is per context) → sync in each context
        for combo in COMBOS:
            vp, th, lg = combo
            base_setup = f"localStorage.setItem('br.theme','{th}'); localStorage.setItem('br.lang','{lg}');"
            for name, hashp, setup in ROUTES:
                if not want(name): continue
                where = f'member {name} [{vp}/{th}/{lg}]'
                print('…', where, flush=True)
                url = '/app/' + hashp
                # each state uses its own context (fresh IndexedDB): sync first
                def full_setup(s=setup):
                    return base_setup + s
                crawl_member = combo in CLICK
                # sync happens on first load; wait for it inside crawl via setup page
                ctxo = {**VP[vp]}
                # do the sync priming inline: open, wait for lastSync, then run crawl in the same browser (storage per context)
                ctx_state = None
                ctx = br.new_context(**ctxo); pg = ctx.new_page(); errs0 = []; attach(pg, where + ' (prime)', errs0)
                pg.goto(B + '/app/#/setlists')
                try: pg.wait_for_function("localStorage.getItem('br.lastSync')", timeout=60000)
                except Exception: errors.append(where + ': library never synced')
                pg.wait_for_timeout(300)
                live = setup.startswith('async')
                pg.evaluate(base_setup if live else full_setup())
                ctx_state = ctx.storage_state(indexed_db=True)
                ctx.close(); errors.extend(errs0)
                crawl_state(br, {**ctxo, 'storage_state': ctx_state}, url, setup if live else '', lg, where, crawl_member, set(), False)
    if A.only != 'member':
        lib = json.loads((ROOT / 'public/content/library.json').read_text())
        songs = lib['songs']
        withscore = next((s['id'] for s in songs if any('scores/' in f for f in lib.get('files', {}) if f.startswith('songs/' + s['id'] + '/'))), songs[0]['id'])
        sixeight = next((s['id'] for s in songs if s.get('timeSig') == '6/8' and s.get('chart')), songs[0]['id'])
        withcount = next((s['id'] for s in songs if (s.get('tracks') or {}).get('count')), songs[0]['id'])
        sl = lib['setlists'][0]['id'] if lib.get('setlists') else ''
        AROUTES = [('admin-home', '/', ''), ('admin-song', f'/#song/{withscore}', ''), ('admin-song-6/8', f'/#song/{sixeight}', ''),
                   ('admin-song-count', f'/#song/{withcount}', ''), ('admin-setlist', f'/#setlist/{sl}', ''),
                   ('admin-setlists-tab', '/', "document.querySelector('.tabs button[data-side=setlists]')?.click()"),
                   ('admin-chart-text', f'/#song/{withscore}', "document.querySelector('#chtext')?.click()"),
                   ('admin-score', f'/#song/{withscore}', "document.querySelector('#sheets [data-edit]')?.click()")]
        for combo in COMBOS:
            vp, th, lg = combo
            for name, url, setup in AROUTES:
                if not want(name): continue
                where = f'{name} [{vp}/{th}/{lg}]'
                print('…', where, flush=True)
                ctx = br.new_context(**VP[vp]); pg = ctx.new_page()
                pg.goto(B + '/'); pg.evaluate(f"localStorage.setItem('br.theme','{th}'); localStorage.setItem('br.lang','{lg}')")
                st = ctx.storage_state(); ctx.close()
                crawl_state(br, {**VP[vp], 'storage_state': st}, url, setup, lg, where, combo in CLICK, set(), True)
    br.close()

order = {'error': 0, 'layout': 1, 'i18n': 2, 'dead': 3, 'a11y': 4, 'slow': 5, 'crawler': 6}
rep = {'stats': {**stats, 'seconds': round(time.time() - t_start)}, 'errors': sorted(set(errors)),
       'findings': [{'cat': c, 'msg': m, 'where': sorted(w)[:6], 'n': len(w)} for (c, m), w in sorted(findings.items(), key=lambda kv: (order.get(kv[0][0], 9), kv[0][1]))]}
if A.json: Path(A.json).write_text(json.dumps(rep, ensure_ascii=False, indent=1))
print(f"\n== qa-crawl: {stats['states']} page states, {stats['clicks']} controls exercised, {rep['stats']['seconds']} s")
print(f"== errors: {len(rep['errors'])}")
for e in rep['errors'][:60]: print('  !', e)
by = {}
for f in rep['findings']: by.setdefault(f['cat'], []).append(f)
for cat in sorted(by, key=lambda c: order.get(c, 9)):
    print(f"== {cat}: {len(by[cat])}")
    for f in by[cat][:200]: print(f"  - {f['msg']}   ({f['n']}× e.g. {f['where'][0]})")
fail = rep['errors'] or any(f['cat'] in ('layout', 'i18n', 'dead', 'crawler') for f in rep['findings'])
sys.exit(1 if rep['errors'] else 0)
