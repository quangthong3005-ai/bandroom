#!/usr/bin/env python3
"""Headless smoke test of the member app + Admin pages (no page errors allowed).
   PORT=8792 node admin/server.mjs   then   python3 tools/smoke-test.py [--base http://127.0.0.1:8792]"""
import argparse, json, sys
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser(); ap.add_argument('--base', default='http://127.0.0.1:8792'); a = ap.parse_args()
B = a.base; errors = []; checks = {}

def ok(name, cond):
    checks[name] = bool(cond)

with sync_playwright() as p:
    br = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    ctx = br.new_context(viewport={'width': 390, 'height': 844})
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append('member: ' + str(e)))
    # unreachable external hosts (sandbox / offline) are not app errors: PeerJS broker fetches, the Supabase relay socket
    pg.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and not m.text.startswith("WebSocket connection to 'wss://") and errors.append('member console: ' + m.text[:200]))
    pg.goto(B + '/app/#/setlists')
    pg.wait_for_function("localStorage.getItem('br.lastSync')", timeout=60000)
    pg.wait_for_selector('.sl-card')
    ok('setlists', pg.locator('.sl-card').count() > 0)
    # setlist page → song in setlist
    pg.locator('.sl-card').first.click(); pg.wait_for_selector('.rows a.row')
    ok('setlist rows', pg.locator('.rows a.row').count() > 0)
    ok('setlist tempo line', pg.locator('.rows .tline').count() > 0)
    pg.locator('.rows a.row').first.click(); pg.wait_for_selector('#sheet > *')
    ok('song nav (setlist)', pg.locator('.songnav').count() == 1)
    # chord chart + transpose
    has_chart = pg.locator('[data-vm=chords]').count() > 0
    ok('chords view', has_chart and pg.locator('#sheet .cc-bar').count() > 0)
    k0 = pg.locator('#trkey').text_content() if pg.locator('#trkey').count() else ''
    if pg.locator('[data-tr="1"]').count():
        c0 = pg.locator('#sheet .cc-bar').first.inner_text()
        pg.click('[data-tr="1"]'); pg.wait_for_timeout(300)
        ok('transpose key changes', pg.locator('#trkey').text_content() != k0)
        pg.click('[data-tr="0"]'); pg.wait_for_timeout(200)
    # tap a bar → metronome / backing plays from there
    bars = pg.locator('#sheet .cc-bar')
    if bars.count() > 3:
        bars.nth(3).click(); pg.wait_for_timeout(600)
        ok('tap bar starts', 'Từ ô' in (pg.locator('#toast').text_content() or ''))
        if pg.locator('[data-mm="go"].on').count(): pg.click('[data-mm="go"]')
    # lyrics view
    pg.click('[data-vm=lyrics]'); pg.wait_for_timeout(300)
    ok('lyrics view', pg.locator('#sheet .lyr, #sheet .lyr-empty').count() > 0)
    # sheet (score) view if any
    if pg.locator('[data-vm=sheet]').count():
        pg.click('[data-vm=sheet]'); pg.wait_for_timeout(1500)
        ok('sheet view', pg.locator('#sheet svg, #sheet canvas, #sheet img').count() > 0)
    pg.evaluate("localStorage.setItem('br.viewmode','chords')")
    # mini metronome
    if pg.locator('[data-mm="go"]').count():
        pg.click('[data-mm="go"]'); pg.wait_for_timeout(800)
        ok('mini metronome runs', pg.locator('[data-mm="go"].on').count() == 1)
        pg.click('[data-mm="go"]')
    # songs list + search + open from list
    pg.evaluate("location.hash = '#/songs'"); pg.wait_for_selector('#songrows a.row')
    # query = a title's first word without diacritics, cut short (tests the folded search key)
    qword = pg.evaluate("(() => { const t = document.querySelectorAll('#songrows .row-main b')[7].textContent; return t.split(' ')[0].normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().slice(0, 4); })()")
    pg.fill('.search input', qword); pg.wait_for_timeout(400)
    n = pg.locator('#songrows a.row').count(); ok('search no-diacritics', n > 0)
    pg.fill('.search input', ''); pg.wait_for_timeout(300)
    pg.locator('#songrows a.row').nth(10).click(); pg.wait_for_selector('#sheet > *')
    ok('song from list', pg.locator('.bar-title h1').count() > 0)
    # metronome page
    pg.evaluate("location.hash = '#/metronome'"); pg.wait_for_timeout(400)
    ok('metronome page', pg.locator('#view').inner_text().strip() != '')
    # settings
    pg.evaluate("location.hash = '#/settings'"); pg.wait_for_selector('#role')
    pg.wait_for_timeout(500)
    ok('settings detail stat', 'offline' in (pg.locator('#detst').text_content() or ''))
    # Live Sync page
    pg.evaluate("location.hash = '#/sync'"); pg.wait_for_timeout(800)
    ok('live sync page', pg.locator('#view').inner_text().strip() != '')
    # performance mode
    slid = pg.evaluate("JSON.parse(JSON.stringify(document.querySelector('a')?.href||''))")
    pg.evaluate("location.hash = '#/setlists'"); pg.wait_for_selector('.sl-card')
    h = pg.locator('.sl-card').first.get_attribute('href').replace('#/setlist/', '')
    pg.evaluate(f"location.hash = '#/live/{h}/0'"); pg.wait_for_timeout(1200)
    ok('performance mode', pg.locator('#view').inner_text().strip() != '')
    # member editor (pending songs): invite code set → #/edit/<id>
    pg.evaluate("localStorage.setItem('br.cloud.code','test-code'); localStorage.setItem('br.cloud.name','Tester')")
    pg.evaluate("location.hash = '#/songs'"); pg.wait_for_selector('#songrows a.row')
    sid = pg.locator('#songrows a.row').nth(2).get_attribute('href').replace('#/song/', '')
    pg.evaluate(f"location.hash = '#/edit/{sid}'"); pg.wait_for_timeout(800)
    ok('member editor loads song', (pg.locator('#ed-title').input_value() if pg.locator('#ed-title').count() else '') != '')
    ok('member editor chart', pg.locator('#ed-prev .cc-bar').count() > 0)
    pg.evaluate("location.hash = '#/edit/new'"); pg.wait_for_timeout(500)
    ok('member editor new', pg.locator('#ed-title').count() == 1)
    pg.evaluate("localStorage.removeItem('br.cloud.code')")
    # English UI
    pg.evaluate("localStorage.setItem('br.lang','en')"); pg.evaluate("location.hash = '#/songs'"); pg.reload(); pg.wait_for_selector('#songrows a.row')
    ok('i18n en', 'Songs' in pg.locator('.bar-title h1').inner_text())
    pg.evaluate("localStorage.setItem('br.lang','vi')")
    # offline: reload, open a setlist song
    ctx.set_offline(True)
    pg.evaluate("location.hash = '#/setlists'"); pg.reload(); pg.wait_for_selector('.sl-card')
    pg.locator('.sl-card').first.click(); pg.wait_for_selector('.rows a.row')
    pg.locator('.rows a.row').nth(1).click(); pg.wait_for_selector('#sheet > *')
    ok('offline setlist song chart', pg.locator('#sheet .cc-bar').count() > 0 or pg.locator('[data-vm=chords]').count() == 0)
    ctx.set_offline(False)
    ctx.close()

    # ---------------- Admin ----------------
    ctx = br.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append('admin: ' + str(e)))
    pg.goto(B + '/'); pg.wait_for_selector('#list .item')
    pg.fill('#filter', qword); pg.wait_for_timeout(300)
    ok('admin search', pg.locator('#list .item').count() > 0)
    pg.fill('#filter', ''); pg.wait_for_timeout(300)
    pg.locator('#list .item').nth(2).click(); pg.wait_for_selector('#cheditor')
    ok('admin song editor', pg.locator('#chprev .cc-bar').count() > 0)
    ok('admin active item', pg.locator('#list .item.active').count() == 1)
    pg.click('.tabs button[data-side="setlists"]'); pg.wait_for_timeout(200)
    pg.locator('#list .item').first.click(); pg.wait_for_selector('#plist .p')
    before = pg.locator('#items .it').count()
    pg.fill('#pf', qword); pg.wait_for_timeout(300)
    pg.locator('#plist .p').first.click(); pg.wait_for_timeout(300)
    ok('admin setlist add song', pg.locator('#items .it').count() == before + 1)
    pg.locator('#items [data-rm]').last.click(); pg.wait_for_timeout(1200)
    ctx.close(); br.close()

print(json.dumps({'checks': checks, 'failed': [k for k, v in checks.items() if not v], 'errors': errors[:20]}, ensure_ascii=False, indent=1))
sys.exit(1 if errors or not all(checks.values()) else 0)
