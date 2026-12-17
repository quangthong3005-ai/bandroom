#!/usr/bin/env python3
"""Output routing to other devices (laptop + wired headphones) — headless check with simulated output devices.

  PORT=8796 node admin/server.mjs     then     python3 tools/routing-test.py [--base http://127.0.0.1:8796]

The browser gets 3 fake audio outputs (default, 'spk' MacBook Pro Speakers, 'hp' External Headphones) and a fake
setSinkId. Every AudioNode.connect/disconnect is recorded, so for each sound source that is playing we can tell which
outputs it reaches ('main' = the AudioContext's own device, 'dev:<id>' = a MediaStream → <audio>.setSinkId(id) bus)
and with what gain. Checks:
  * song page mini mixer: routing toggle offered with ≥2 devices, device options listed, click → headphones,
    sheet → speakers, re-routing while the metronome plays (never two outputs at once = no doubled sound),
    mute / volume on a device-routed channel, headphones unplugged → "Thiết bị khác (đang không cắm)", no errors,
    routing off → everything back on the main device
  * Live page output panel, Admin backing panel, Admin score editor mixer: options shown, route change applies
Exit 1 on any failed check or console/page error."""
import argparse, json, sys
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser(); ap.add_argument('--base', default='http://127.0.0.1:8796'); A = ap.parse_args(); B = A.base

FAKE = r"""(() => {
  window.__qaDevs = [{ deviceId: 'default', kind: 'audiooutput', label: 'Default - MacBook Pro Speakers', groupId: 'g1' },
    { deviceId: 'spk', kind: 'audiooutput', label: 'MacBook Pro Speakers', groupId: 'g1' },
    { deviceId: 'hp', kind: 'audiooutput', label: 'External Headphones', groupId: 'g2' },
    { deviceId: 'mic', kind: 'audioinput', label: 'Mic', groupId: 'g1' }];
  if (navigator.mediaDevices) navigator.mediaDevices.enumerateDevices = async () => window.__qaDevs.map(d => ({ ...d, toJSON() { return d; } }));
  const sink = function (id) { if (id && !window.__qaDevs.some(d => d.deviceId === id && d.kind === 'audiooutput')) return Promise.reject(new DOMException('device not found', 'NotFoundError')); this.__sink = id; return Promise.resolve(); };
  HTMLMediaElement.prototype.setSinkId = sink;
  if (window.AudioContext) AudioContext.prototype.setSinkId = sink;
  // audio graph bookkeeping
  const E = window.__qaE = new Map(); const live = window.__qaLive = new Set(); const els = window.__qaEls = [];
  const oc = AudioNode.prototype.connect; AudioNode.prototype.connect = function (d, ...a) { if (d instanceof AudioNode) { if (!E.has(this)) E.set(this, new Set()); E.get(this).add(d); } return oc.call(this, d, ...a); };
  const od = AudioNode.prototype.disconnect; AudioNode.prototype.disconnect = function (d, ...a) { const r = od.call(this, d, ...a); if (d instanceof AudioNode) E.get(this)?.delete(d); else if (d === undefined) E.delete(this); return r; };
  const os = AudioScheduledSourceNode.prototype.start; AudioScheduledSourceNode.prototype.start = function (...a) { live.add(this); this.addEventListener('ended', () => live.delete(this)); this.__tag = this.__tag || (this instanceof OscillatorNode ? 'osc' : 'buf'); return os.apply(this, a); };
  const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, get() { return d.get.call(this); }, set(v) { if (v && !els.includes(this)) els.push(this); d.set.call(this, v); } });
  // which outputs does each live source reach, and with what gain (product of GainNode values on the loudest path)
  window.__qaReach = () => {
    const sinkName = (n) => { if (n instanceof AudioDestinationNode) return 'main'; if (window.MediaStreamAudioDestinationNode && n instanceof MediaStreamAudioDestinationNode) { const el = els.find(e => e.srcObject === n.stream); return 'dev:' + (el ? (el.__sink || '?') : 'noel'); } return null; };
    const out = [];
    for (const s of live) {
      const res = {}; const walk = (n, g, depth, seen) => { if (depth > 40 || seen.has(n)) return; const nm = sinkName(n); if (nm) { res[nm] = Math.max(res[nm] ?? 0, g); return; }
        const gg = n instanceof GainNode ? g * n.gain.value : g; seen.add(n); for (const x of E.get(n) || []) walk(x, gg, depth + 1, seen); seen.delete(n); };
      walk(s, 1, 0, new Set()); out.push(res);
    }
    return out;
  };
  window.__qaDelay = () => { let mx = -1; for (const s of live) { const walk = (n, d, depth, seen) => { if (depth > 40 || seen.has(n)) return; if (n instanceof AudioDestinationNode) { mx = Math.max(mx, d); return; }
      const dd = n instanceof DelayNode ? d + n.delayTime.value : d; seen.add(n); for (const x of E.get(n) || []) walk(x, dd, depth + 1, seen); seen.delete(n); }; walk(s, 0, 0, new Set()); } return mx; };
})();"""

checks = {}; errors = []; info = {}
def ok(name, cond, detail=None):
    checks[name] = bool(cond)
    if detail is not None and not cond: info[name] = detail

def reach(pg, ms=700):
    """sinks reached by sources playing during the next ms"""
    seen = []
    for _ in range(max(1, ms // 100)):
        seen += pg.evaluate("window.__qaReach()"); pg.wait_for_timeout(100)
    return seen

def attach(pg, tag):
    pg.on('pageerror', lambda e: errors.append(f'{tag}: {e}'))
    pg.on('console', lambda m: m.type == 'error' and 'supabase' not in m.text and 'Failed to load resource' not in m.text and errors.append(f'{tag} console: {m.text[:200]}'))

with sync_playwright() as p:
    br = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    ctx = br.new_context(viewport={'width': 1280, 'height': 900}); ctx.add_init_script(FAKE)
    pg = ctx.new_page(); attach(pg, 'member')
    pg.goto(B + '/app/#/setlists'); pg.wait_for_function("localStorage.getItem('br.lastSync')", timeout=60000)
    lib = json.loads(pg.evaluate("fetch('/app/content/library.json').then(r => r.text())"))
    song = next(s['id'] for s in lib['songs'] if s.get('chart') and any(f.startswith(f"songs/{s['id']}/scores/") for f in lib.get('files', {})))
    pg.evaluate("localStorage.removeItem('br.out'); localStorage.setItem('br.viewmode','chords'); localStorage.removeItem('br.mix3')")
    pg.goto(B + f'/app/#/song/{song}'); pg.reload(); pg.wait_for_selector('#sheet .cc-bar'); pg.wait_for_timeout(800)

    # --- normal playback, no routing: everything on the main device
    pg.click('[data-mm="go"]'); pg.wait_for_timeout(600)
    r0 = reach(pg); ok('no routing: click plays on main only', r0 and all(list(x) == ['main'] for x in r0 if x), r0[:4])
    pg.click('[data-mm="go"]')

    # --- mini mixer: routing toggle offered (2 devices), options
    pg.click('[data-act="mix3"]'); pg.wait_for_timeout(500)
    rt = pg.locator('#mix3 [data-rt]')
    ok('mixer: routing toggle offered with 2 devices', rt.count() == 1 and 'thiết bị' in pg.locator('#mix3 .mx3-rt').inner_text(), pg.locator('#mix3').inner_text()[:300])
    rt.check(); pg.wait_for_timeout(500)
    opts = pg.evaluate("[...document.querySelectorAll('#mix3 [data-route=click] option')].map(o => o.value + '|' + o.textContent)")
    ok('mixer: headphones listed', any(o.startswith('dev:hp|') and 'External Headphones' in o for o in opts), opts)
    ok('mixer: speakers listed', any(o.startswith('dev:spk|') for o in opts), opts)
    ok('mixer: default device not listed as "other"', not any(o.startswith('dev:default') for o in opts), opts)
    pg.select_option('#mix3 [data-route=click]', 'dev:hp'); pg.wait_for_timeout(300)
    if pg.locator('#mix3 [data-route=sheet]').count(): pg.select_option('#mix3 [data-route=sheet]', 'dev:spk')
    pg.wait_for_timeout(300)
    ok('mixer: device offset slider shown', pg.locator('#mix3 [data-comp]').count() == 1)

    # --- click → headphones while playing; re-route while playing
    pg.evaluate("document.querySelector('#mix3').hidden = true")
    pg.click('[data-mm="go"]'); pg.wait_for_timeout(500)
    r1 = [x for x in reach(pg) if x]
    ok('click → headphones only', r1 and any(list(x) == ['dev:hp'] for x in r1) and not any('main' in x for x in r1 if 'dev:hp' in x), r1[:6])
    ok('never two outputs at once (click→hp)', all(len(x) == 1 for x in r1), r1[:6])
    pg.evaluate("document.querySelector('#mix3').hidden = false")
    pg.select_option('#mix3 [data-route=click]', '1-2'); pg.wait_for_timeout(400)
    r2 = [x for x in reach(pg) if x]
    ok('re-route while playing: click → main', r2 and all(list(x) in (['main'], ['dev:spk']) for x in r2) and any(list(x) == ['main'] for x in r2), r2[:6])
    pg.select_option('#mix3 [data-route=click]', 'dev:hp'); pg.wait_for_timeout(400)
    r3 = [x for x in reach(pg) if x]
    ok('re-route back while playing: click → headphones, no doubling', r3 and all(len(x) == 1 for x in r3) and any(list(x) == ['dev:hp'] for x in r3), r3[:6])
    # volume + mute on the device-routed click
    pg.evaluate("(() => { const r = document.querySelector('#mix3 [data-vol=click]'); r.value = '0.3'; r.dispatchEvent(new Event('input', { bubbles: true })); })()"); pg.wait_for_timeout(400)
    r4 = [x.get('dev:hp') for x in reach(pg) if x.get('dev:hp') is not None]
    ok('volume applies on device route', r4 and max(r4) <= 0.31 + 1e-6 and max(r4) > 0, r4[:6])
    pg.click('#mix3 [data-mute=click]'); pg.wait_for_timeout(400)
    r5 = [x.get('dev:hp') for x in reach(pg) if x.get('dev:hp') is not None]
    ok('mute applies on device route', not r5 or max(r5) == 0, r5[:6])
    pg.click('#mix3 [data-mute=click]'); pg.wait_for_timeout(200)
    # comp slider
    pg.evaluate("(() => { const r = document.querySelector('#mix3 [data-comp]'); if (!r) return; r.value = '40'; r.dispatchEvent(new Event('input', { bubbles: true })); })()")
    ok('comp stored', (json.loads(pg.evaluate("localStorage.getItem('br.out')")) or {}).get('devComp') == 40)
    # offset only while a channel really uses another device: all on ports → main output not delayed
    pg.select_option('#mix3 [data-route=click]', '1-2'); pg.select_option('#mix3 [data-route=sheet]', 'click'); pg.wait_for_timeout(500)
    def maxdelay():
        v = -1
        for _ in range(10): v = max(v, pg.evaluate("window.__qaDelay()")); pg.wait_for_timeout(80)
        return v
    dl = maxdelay()
    ok('no device routes → main output not delayed by the offset', abs(dl) < 1e-9, dl)
    pg.select_option('#mix3 [data-route=sheet]', 'dev:spk'); pg.wait_for_timeout(300)
    dl2 = maxdelay()
    ok('device route in use → main delayed by the offset', abs(dl2 - 0.04) < 1e-3, dl2)
    pg.select_option('#mix3 [data-route=click]', 'dev:hp'); pg.wait_for_timeout(300)
    # sheet sound (score sheet voice ticks with the metronome) → speakers
    ok('sheet route stored', (json.loads(pg.evaluate("localStorage.getItem('br.out')")) or {}).get('routes', {}).get('sheet') == 'dev:spk')

    # --- headphones unplugged while playing
    pg.evaluate("window.__qaDevs = window.__qaDevs.filter(d => d.deviceId !== 'hp'); navigator.mediaDevices.dispatchEvent(new Event('devicechange'))")
    pg.wait_for_timeout(800)
    sel = pg.evaluate("(() => { const s = document.querySelector('#mix3 [data-route=click]'); return s ? s.options[s.selectedIndex].textContent : null; })()")
    ok('unplugged: shown as "Thiết bị khác (đang không cắm)"', sel and 'không cắm' in sel, sel)
    ok('unplugged: toggle still offered', pg.locator('#mix3 [data-rt]').count() == 1)
    r6 = [x for x in reach(pg) if x]
    ok('unplugged: click still playing somewhere, not doubled', r6 and all(len(x) == 1 for x in r6), r6[:6])
    pg.evaluate("document.querySelector('#mix3').hidden = true"); pg.click('[data-mm="go"]')
    # a fresh page with the stale route: no errors, plays
    pg.reload(); pg.wait_for_selector('#sheet .cc-bar'); pg.wait_for_timeout(500)
    pg.click('[data-mm="go"]'); pg.wait_for_timeout(500)
    r7 = [x for x in reach(pg) if x]
    ok('stale device route after reload: still sounds, not doubled', r7 and all(len(x) == 1 for x in r7), r7[:6])
    # routing off → main
    pg.click('[data-act="mix3"]'); pg.wait_for_timeout(300); pg.locator('#mix3 [data-rt]').uncheck(); pg.wait_for_timeout(400)
    r8 = [x for x in reach(pg) if x]
    ok('routing off while playing: back to main only', r8 and all(list(x) == ['main'] for x in r8), r8[:6])
    pg.evaluate("document.querySelector('#mix3').hidden = true"); pg.click('[data-mm="go"]')
    pg.evaluate("window.__qaDevs.push({ deviceId: 'hp', kind: 'audiooutput', label: 'External Headphones', groupId: 'g2' })")

    # --- Live page output panel (leader on this Mac)
    pg.evaluate("localStorage.setItem('br.out', JSON.stringify({ on: true, routes: { click: 'dev:hp' } }))")
    pg.goto(B + '/app/#/sync'); pg.reload(); pg.wait_for_timeout(1500)
    if pg.locator('#outpanel').count():
        lo = pg.evaluate("[...document.querySelectorAll('#outpanel [data-route=click] option')].map(o => o.value)")
        ok('live panel: device options', 'dev:hp' in lo and 'dev:spk' in lo, lo)
        ok('live panel: click on headphones selected', pg.evaluate("document.querySelector('#outpanel [data-route=click]').value") == 'dev:hp')
        ok('live panel: sync test button', pg.locator('#outpanel [data-o=synctest]').count() == 1)
        pg.click('#outpanel [data-o=synctest]'); pg.wait_for_timeout(300)
        rr = [x for x in reach(pg, 500) if x]
        ok('live panel: sync test ticks reach headphones and main', any('dev:hp' in x for x in rr) and any('main' in x for x in rr), rr[:8])
        pg.select_option('#outpanel [data-route=count]', 'dev:hp'); pg.wait_for_timeout(300)
        ok('live panel: route change stored', (json.loads(pg.evaluate("localStorage.getItem('br.out')")) or {}).get('routes', {}).get('count') == 'dev:hp')
    else: ok('live panel present', False, 'no #outpanel on #/sync')
    ctx.close()

    # --- Admin: backing panel + score editor mixer
    ctx = br.new_context(viewport={'width': 1440, 'height': 900}); ctx.add_init_script(FAKE); pg = ctx.new_page(); attach(pg, 'admin')
    pg.goto(B + '/'); pg.evaluate("localStorage.setItem('br.out', JSON.stringify({ on: true, routes: { click: 'dev:hp' } }))")
    pg.goto(B + f'/#song/{song}'); pg.reload(); pg.wait_for_selector('#aoutpanel select', timeout=15000); pg.wait_for_timeout(600)
    ao = pg.evaluate("[...document.querySelectorAll('#aoutpanel [data-route=click] option')].map(o => o.value)")
    ok('admin backing panel: device options', 'dev:hp' in ao, ao)
    pg.select_option('#aoutpanel [data-route=sheet]', 'dev:spk'); pg.wait_for_timeout(300)
    ok('admin backing panel: route change stored', (json.loads(pg.evaluate("localStorage.getItem('br.out')")) or {}).get('routes', {}).get('sheet') == 'dev:spk')
    pg.click('#sheets [data-edit]'); pg.wait_for_selector('.se', timeout=15000); pg.wait_for_timeout(800)
    mixb = pg.locator('.se [data-a="mix"], .se [data-a="mixer"], .se .mixwrap button, .se [aria-label*="Mixer"], .se [title*="Mixer"]')
    if mixb.count(): mixb.first.click(); pg.wait_for_timeout(500)
    so = pg.evaluate("[...document.querySelectorAll('.se [data-route] option')].map(o => o.value)")
    ok('score editor mixer: device options', 'dev:hp' in so, so[:20])
    # play the score: notes → sheet route (speakers)
    pg.keyboard.press('Escape'); pg.click('.se [data-a="play"]'); pg.wait_for_timeout(900)
    rs = [x for x in reach(pg, 900) if x]
    ok('score playback reaches one output per source', rs and all(len(x) == 1 for x in rs), rs[:6])
    pg.click('.se [data-a="play"]')
    ctx.close(); br.close()

print(json.dumps({'checks': checks, 'failed': [k for k, v in checks.items() if not v], 'detail': info, 'errors': errors[:20]}, ensure_ascii=False, indent=1))
sys.exit(1 if errors or not all(checks.values()) else 0)
