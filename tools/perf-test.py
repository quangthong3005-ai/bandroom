#!/usr/bin/env python3
"""Headless timing of the member app + Admin with a big library (see tools/gen-test-library.mjs).
   PORT=8792 node admin/server.mjs   (in another shell)
   python3 tools/perf-test.py [--base http://127.0.0.1:8792] [--cpu 4]
Prints one JSON object with timings in ms. --cpu N = Chrome CPU throttling (4 ≈ mid-range phone) for the member app."""
import json, sys, time, argparse
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument('--base', default='http://127.0.0.1:8792')
ap.add_argument('--cpu', type=float, default=4)
ap.add_argument('--skip-admin', action='store_true')
ap.add_argument('--skip-member', action='store_true')
a = ap.parse_args()
B = a.base
out = {}
errors = []

WAIT_JS = """([sel, min]) => new Promise((res) => { const t0 = performance.now();
  const ok = () => document.querySelectorAll(sel).length >= min;
  if (ok()) return res(0);
  const mo = new MutationObserver(() => { if (ok()) { mo.disconnect(); res(performance.now() - t0); } });
  mo.observe(document.documentElement, { childList: true, subtree: true });
  setTimeout(() => { mo.disconnect(); res(-1); }, 60000); })"""

# type a query one char at a time; per keystroke: time until the list stops changing (results shown)
TYPE_JS = """async ([inputSel, listSel, text]) => {
  const inp = document.querySelector(inputSel); const list = document.querySelector(listSel); const times = [];
  for (let i = 1; i <= text.length; i++) {
    const t0 = performance.now(); let last = t0;
    const mo = new MutationObserver(() => { last = performance.now(); }); mo.observe(list, { childList: true, subtree: true });
    inp.value = text.slice(0, i); inp.dispatchEvent(new Event('input', { bubbles: true }));
    const handler = performance.now() - t0;
    await new Promise(r => setTimeout(r, 400)); mo.disconnect();
    times.push({ handler: Math.round(handler), shown: Math.round(last - t0) });
  }
  return { maxHandler: Math.max(...times.map(t => t.handler)), maxShown: Math.max(...times.map(t => t.shown)), rows: list.querySelectorAll('.row, .item, .p').length };
}"""

def timed(page, fn):
    t0 = time.perf_counter(); fn(); return round((time.perf_counter() - t0) * 1000)

with sync_playwright() as p:
    br = p.chromium.launch()
    # ---------------- member app ----------------
    def member():
        ctx = br.new_context(viewport={'width': 390, 'height': 844})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append('member: ' + str(e)))
        page.on('console', lambda m: m.type == 'error' and errors.append('member console: ' + m.text[:200]))
        cdp = ctx.new_cdp_session(page)
        if a.cpu > 1: cdp.send('Emulation.setCPUThrottlingRate', {'rate': a.cpu})
        t0 = time.perf_counter()
        page.goto(B + '/app/#/songs')
        page.evaluate(WAIT_JS, ['#songrows .row', 1])
        out['member_first_load_songs_ms'] = round((time.perf_counter() - t0) * 1000)
        # wait for the sync to finish (spinner stops)
        try:
            page.wait_for_function("() => localStorage.getItem('br.lastSync')", timeout=60000, polling=50)
            out['member_first_sync_done_ms'] = round((time.perf_counter() - t0) * 1000)
        except Exception as e: out['member_first_sync_done_ms'] = 'TIMEOUT 60s'
        out['member_rows_in_dom'] = page.evaluate("document.querySelectorAll('#songrows .row').length")
        out['member_songs_header'] = page.evaluate("document.querySelector('.bar-title small')?.textContent")
        out['member_localStorage_kb'] = page.evaluate("Math.round(Object.keys(localStorage).reduce((n,k)=>n+k.length+(localStorage.getItem(k)||'').length,0)/1024)")
        # warm reload
        t0 = time.perf_counter()
        page.reload(); page.evaluate(WAIT_JS, ['#songrows .row', 1])
        out['member_reload_songs_ms'] = round((time.perf_counter() - t0) * 1000)
        page.wait_for_timeout(1500)
        out['member_search'] = page.evaluate(TYPE_JS, ['.search input', '#songrows', 'mua sai'])
        page.evaluate("document.querySelector('.search input').value=''; document.querySelector('.search input').dispatchEvent(new Event('input',{bubbles:true}))")
        page.wait_for_timeout(500)
        # scroll to the bottom of the list
        t0 = time.perf_counter()
        page.evaluate("async () => { for (let k = 0; k < 40; k++) { window.scrollTo(0, document.body.scrollHeight); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); } }")
        out['member_scroll_40_frames_ms'] = round((time.perf_counter() - t0) * 1000)
        # song page (a song that is not in a setlist)
        sid = page.evaluate("document.querySelectorAll('#songrows a.row')[5]?.getAttribute('href')")
        t0 = time.perf_counter()
        page.evaluate("h => location.hash = h", sid)
        page.evaluate(WAIT_JS, ['#sheet .chart, #sheet .lyr, #sheet canvas, #sheet .cc, #sheet > *', 1])
        out['member_open_song_ms'] = round((time.perf_counter() - t0) * 1000)
        out['member_song_has_chart'] = page.evaluate("!!document.querySelector('[data-vm=chords]')")
        t0 = time.perf_counter()
        page.evaluate("location.hash = '#/setlists'")
        page.evaluate(WAIT_JS, ['.sl-card', 1])
        out['member_setlists_ms'] = round((time.perf_counter() - t0) * 1000)
        slh = page.evaluate("document.querySelector('.sl-card')?.getAttribute('href')")
        t0 = time.perf_counter()
        page.evaluate("h => location.hash = h", slh)
        page.evaluate(WAIT_JS, ['.rows a.row', 1])
        out['member_setlist_page_ms'] = round((time.perf_counter() - t0) * 1000)
        out['member_heap_mb'] = page.evaluate("performance.memory ? Math.round(performance.memory.usedJSHeapSize/1e6) : null")
        # offline: reload without network, open a setlist song
        ctx.set_offline(True)
        t0 = time.perf_counter()
        page.evaluate("location.hash = '#/setlists'"); page.reload(); page.evaluate(WAIT_JS, ['.sl-card', 1])
        out['member_offline_reload_setlists_ms'] = round((time.perf_counter() - t0) * 1000)
        page.evaluate("h => location.hash = h", slh); page.evaluate(WAIT_JS, ['.rows a.row', 1])
        sh = page.evaluate("document.querySelector('.rows a.row')?.getAttribute('href')")
        page.evaluate("h => location.hash = h", sh)
        out['member_offline_song_chart'] = page.evaluate(WAIT_JS, ['#sheet .chart, #sheet svg, #sheet .cc', 1]) >= 0 and page.evaluate("!!document.querySelector('[data-vm=chords]')")
        ctx.set_offline(False)
        ctx.close()

    if not a.skip_member: member()
    if not a.skip_admin:
        ctx = br.new_context(viewport={'width': 1440, 'height': 900})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append('admin: ' + str(e)))
        t0 = time.perf_counter()
        page.goto(B + '/')
        page.evaluate(WAIT_JS, ['#list .item', 1])
        out['admin_load_list_ms'] = round((time.perf_counter() - t0) * 1000)
        out['admin_items_in_dom'] = page.evaluate("document.querySelectorAll('#list .item').length")
        page.wait_for_timeout(800)
        out['admin_search'] = page.evaluate(TYPE_JS, ['#filter', '#list', 'mua sai'])
        page.evaluate("document.querySelector('#filter').value=''; document.querySelector('#filter').dispatchEvent(new Event('input',{bubbles:true}))")
        page.wait_for_timeout(400)
        t0 = time.perf_counter()
        page.click('#list .item:nth-child(4)')
        page.evaluate(WAIT_JS, ['#cheditor .sec, #cheditor .ch-pick', 1])
        out['admin_open_song_ms'] = round((time.perf_counter() - t0) * 1000)
        # an edit → save round trip
        t0 = time.perf_counter()
        page.fill('[data-f="notes"]', 'perf test note')
        page.wait_for_function("() => /Đã lưu|Saved/.test(document.querySelector('.saved')?.textContent || '')", timeout=60000)
        out['admin_edit_save_roundtrip_ms'] = round((time.perf_counter() - t0) * 1000)
        page.click('.tabs button[data-side="setlists"]')
        page.wait_for_timeout(300)
        t0 = time.perf_counter()
        page.click('#list .item:nth-child(1)')
        page.evaluate(WAIT_JS, ['#plist .p', 1])
        out['admin_open_setlist_ms'] = round((time.perf_counter() - t0) * 1000)
        out['admin_picker'] = page.evaluate(TYPE_JS, ['#pf', '#plist', 'mua sai'])
        out['admin_heap_mb'] = page.evaluate("performance.memory ? Math.round(performance.memory.usedJSHeapSize/1e6) : null")
        ctx.close()
    br.close()
out['errors'] = errors[:20]
print(json.dumps(out, ensure_ascii=False, indent=1))
