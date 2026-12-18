#!/usr/bin/env python3
"""BandRoom Live Sync — end-to-end test in headless Chromium (LAN WebSocket transport).

  python3 tools/live-e2e.py [--port 8793] [--pages 6] [--raw 3] [--mode lan|online|relay] [--keep]

Adds a temporary test setlist (2 songs with a generated backing stem, a click-only song, a 2-bar break) to
public/content (restored on exit unless --keep), starts the admin server, opens 1 Leader page + N member pages
(+ raw WebSocket members from Node), then runs: open show → join → start setlist → measure playback agreement
across devices → stop → cue a bar + play → auto-advance through the break into the next songs → member leaves /
rejoins mid-song → late join → leader reload mid-song → second leader tab → leader leaves. Fails on console errors.

--mode online exercises the PeerJS path (Leader browser = hub) with an in-page PeerJS mock (a tiny local relay WebSocket
between tabs, order-preserving 3–23 ms delays, arrival event timestamps, unavailable-id / peer-unavailable errors), because the
public PeerJS broker is not reachable from CI sandboxes.

--mode relay = online + the Supabase Realtime relay fallback against tools/mock-realtime.mjs (one-way 30–100 ms latency
with jitter): m1, m2, m3 and the late joiner use "Luôn dùng relay", m4's direct link never opens (symmetric NAT → automatic
fallback after ~6 s), the rest go direct. Also: show discovery from a phone with no direct path, a relay server blip
(all sockets dropped mid-song) and message counts (Supabase billing: 1 per send + 1 per recipient).
In online mode the hub also listens on the mock relay (nobody uses it), so both paths coexist; every mode points the
app's relay at the mock (localStorage br.relay.url), since the real Supabase is not reachable from test sandboxes.

Agreement is measured on the *heard* timeline: every page converts "song position 0" into wall-clock ms via its
AudioContext output timestamp (performance.timeOrigin based, common to all pages on this machine); the spread of
those anchors across pages is the desync a listener would hear (± output latency differences, equal here).
"""
import argparse, json, os, shutil, struct, subprocess, sys, time, math, signal
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
CONTENT = ROOT / 'public' / 'content'
LIB = CONTENT / 'library.json'
ap = argparse.ArgumentParser()
ap.add_argument('--port', type=int, default=8793)
ap.add_argument('--pages', type=int, default=6, help='member pages (headless Chromium)')
ap.add_argument('--raw', type=int, default=3, help='extra raw WebSocket members (Node)')
ap.add_argument('--keep', action='store_true')
ap.add_argument('--json')
ap.add_argument('--mode', default='lan', choices=['lan', 'online', 'relay'])
A = ap.parse_args()
ONLINE = A.mode in ('online', 'relay')
RELAYMODE = A.mode == 'relay'
RELAY_PORT = A.port + 2
FORCED = {'m1', 'm2', 'm3', 'late'} if RELAYMODE else set()
NOP2P = {'m4', 'prober'} if RELAYMODE else set()
if ONLINE: A.raw = 0
RELAY = r"""
const http = require('http'), crypto = require('crypto'); const socks = new Set();
const frame = (s) => { const p = Buffer.from(s); const n = p.length; let h; if (n < 126) h = Buffer.from([0x81, n]); else if (n < 65536) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 126; h.writeUInt16BE(n, 2); } else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); } return Buffer.concat([h, p]); };
const srv = http.createServer(); srv.on('upgrade', (req, sock) => {
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
  sock.setNoDelay(true); socks.add(sock); let buf = Buffer.alloc(0);
  sock.on('close', () => socks.delete(sock)); sock.on('error', () => socks.delete(sock));
  sock.on('data', (d) => { buf = Buffer.concat([buf, d]); for (;;) { if (buf.length < 2) return; let len = buf[1] & 127, off = 2; if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
    if (buf.length < off + 4 + len) return; const op = buf[0] & 15; const m = buf.subarray(off, off + 4); const p = Buffer.from(buf.subarray(off + 4, off + 4 + len)); for (let i = 0; i < p.length; i++) p[i] ^= m[i & 3]; buf = buf.subarray(off + 4 + len);
    if (op === 8) { sock.destroy(); return; } if (op !== 1) continue; const f = frame(p); for (const o of socks) if (o !== sock) o.write(f); } });
}); srv.listen(+process.argv[1]);
"""
MOCK_PEER = r"""(() => {
  // "broker + network": a tiny relay WebSocket (all tabs, any browser context); arrival time is fixed by the sender
  const bc = new EventTarget(); const pend = []; let ws;
  const conn = () => { ws = new WebSocket('ws://127.0.0.1:__RELAY__/'); ws.onopen = () => { while (pend.length) ws.send(pend.shift()); };
    ws.onmessage = (e) => { const ev = new MessageEvent('message', { data: JSON.parse(e.data) }); bc.dispatchEvent(ev); if (bc.onmessage) bc.onmessage(ev); }; };
  conn(); bc.postMessage = (m) => { const s = JSON.stringify(m); if (ws.readyState === 1) ws.send(s); else pend.push(s); };
  const peers = new Map();
  const delay = () => 3 + Math.random() * 20; const post = (m) => bc.postMessage(m);
  class Em { constructor() { this._h = {}; } on(e, f) { (this._h[e] ||= []).push(f); return this; } once(e, f) { const g = (...a) => { this.off(e, g); f(...a); }; return this.on(e, g); } off(e, f) { this._h[e] = (this._h[e] || []).filter(x => x !== f); return this; } emit(e, ...a) { for (const f of this._h[e] || []) try { f(...a); } catch (err) { console.error(err); } } }
  class Conn extends Em {
    constructor(local, remote, cid) { super(); this.local = local; this.peer = remote; this.cid = cid; this.open = false; this.closed = false; this.q = 0; this.dataChannel = { bufferedAmount: 0, onmessage: null }; }
    _deliver(e, d) { const dc = this.dataChannel; if (dc.onmessage) dc.onmessage({ timeStamp: e.timeStamp, data: d }); this.emit('data', d); }
    send(d) { if (!this.open) return; const at = Math.max(this.q, performance.timeOrigin + performance.now() + delay()); this.q = at; post({ type: 'data', to: this.peer, from: this.local.id, cid: this.cid, at, d: JSON.parse(JSON.stringify(d)) }); } // arrival time fixed at send: page jank is not network delay
    close() { if (this.closed) return; this.closed = true; this.open = false; post({ type: 'close', to: this.peer, from: this.local.id, cid: this.cid }); this.local.conns.delete(this.cid); this.emit('close'); }
  }
  class Peer extends Em {
    constructor(id) { super(); if (typeof id !== 'string') id = null; this.id = id || 'p' + Math.random().toString(36).slice(2, 10); this.conns = new Map(); this.open = false; this.destroyed = false; this.disconnected = false;
      const q = Math.random().toString(36).slice(2); let taken = false; const on = (e) => { if (e.data.type === 'taken' && e.data.q === q) taken = true; };
      bc.addEventListener('message', on); post({ type: 'who', id: this.id, q });
      setTimeout(() => { bc.removeEventListener('message', on); if (this.destroyed) return; if (taken) { this.emit('error', { type: 'unavailable-id' }); return; } peers.set(this.id, this); this.open = true; this.emit('open', this.id); }, 150); }
    connect(remote) { const cid = Math.random().toString(36).slice(2); const c = new Conn(this, remote, cid); this.conns.set(cid, c);
      if (window.__noP2P) return c; // symmetric NAT: signalling works, ICE never connects (no error, no open)
      post({ type: 'conn', to: remote, from: this.id, cid });
      setTimeout(() => { if (!c.open && !c.closed) { this.conns.delete(cid); this.emit('error', { type: 'peer-unavailable' }); } }, 1500); return c; }
    destroy() { if (this.destroyed) return; this.destroyed = true; for (const c of [...this.conns.values()]) c.close(); if (peers.get(this.id) === this) peers.delete(this.id); this.open = false; }
    reconnect() {}
  }
  bc.onmessage = (e) => { const m = e.data;
    if (m.type === 'who') { if (peers.has(m.id)) post({ type: 'taken', q: m.q }); return; }
    const p = peers.get(m.to); if (!p) return;
    if (m.type === 'conn') { const c = new Conn(p, m.from, m.cid); p.conns.set(m.cid, c); p.emit('connection', c); setTimeout(() => { if (c.closed) return; c.open = true; c.emit('open'); post({ type: 'accept', to: m.from, from: p.id, cid: m.cid }); }, delay()); return; }
    const c = p.conns.get(m.cid); if (!c) return;
    if (m.type === 'accept') { c.open = true; c.emit('open'); }
    else if (m.type === 'data') { const at = m.at - performance.timeOrigin; setTimeout(() => { if (c.open) c._deliver({ timeStamp: at }, m.d); }, Math.max(0, at - performance.now())); }
    else if (m.type === 'close') { if (!c.closed) { c.closed = true; c.open = false; p.conns.delete(m.cid); c.emit('close'); } }
  };
  addEventListener('pagehide', () => { for (const p of [...peers.values()]) p.destroy(); });
  window.Peer = Peer;
})();"""
BASE = f'http://127.0.0.1:{A.port}'
R = {}

def wav(path, secs, bpm, sr=22050):
    n = int(secs * sr); beat = 60 / bpm; data = bytearray()
    for i in range(n):
        t = i / sr; k = t % beat
        v = (0.6 if int(t / beat) % 4 == 0 else 0.35) * math.sin(2 * math.pi * 1000 * t) * math.exp(-k * 60) if k < 0.05 else 0
        v += 0.05 * math.sin(2 * math.pi * 110 * t)
        data += struct.pack('<h', int(max(-1, min(1, v)) * 32767))
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'wb') as f:
        f.write(b'RIFF' + struct.pack('<I', 36 + len(data)) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, 1, sr, sr * 2, 2, 16) + b'data' + struct.pack('<I', len(data)) + data)

def fixture():
    lib = json.loads(LIB.read_text())
    def song(id, title, bpm, bars, stem):
        s = {'id': id, 'title': title, 'artist': 'test', 'key': 'C', 'bpm': bpm, 'timeSig': '4/4', 'offset': 0, 'preroll': 0, 'countIn': 0, 'notes': '', 'markers': [], 'sheets': [],
             'chart': {'pickup': 0, 'pickupChords': [], 'sections': [{'name': 'A', 'bars': bars, 'chords': [{'c': 'C', 'beats': 4}] * bars}]}, 'stems': [], 'durationManual': 0, 'duration': 0, 'updatedAt': '2026-12-17T00:00:00.000Z'}
        if stem:
            f = f'songs/{id}/stems/backing.wav'; secs = bars * 4 * 60 / bpm + 0.5
            wav(CONTENT / f, secs, bpm); s['stems'] = [{'name': 'backing', 'label': 'Backing', 'file': f}]; s['duration'] = secs
        return s
    a = song('lt-a', 'LT A', 120, 20, True)
    # lyrics + a score sheet: a member switches Hợp âm / Sheet / Lời during the show
    a['chart']['sections'] = [{'name': 'Verse', 'bars': 10, 'chords': [{'c': 'C', 'beats': 4}] * 10}, {'name': 'Chorus', 'bars': 10, 'chords': [{'c': 'G', 'beats': 4}] * 10}]
    a['lyrics'] = '[Verse]\n' + '\n'.join(f'verse line {i}' for i in range(30)) + '\n\n[Chorus]\n' + '\n'.join(f'chorus line {i}' for i in range(30))
    src = next(iter(sorted((CONTENT / 'songs').glob('*/scores/*.json'))), None)
    if src:
        f = 'songs/lt-a/scores/lt-score.json'; (CONTENT / f).parent.mkdir(parents=True, exist_ok=True); shutil.copy(src, CONTENT / f)
        a['sheets'] = [{'file': f, 'type': 'score', 'title': 'LT score'}]
    lib['songs'] = [x for x in lib['songs'] if not x['id'].startswith('lt-')] + [a, song('lt-b', 'LT B', 120, 5, True), song('lt-c', 'LT C', 100, 4, False)]
    lib['setlists'] = [x for x in lib['setlists'] if x['id'] != 'lt-set'] + [{'id': 'lt-set', 'name': 'LT', 'date': '2000-01-01', 'time': '', 'venue': '', 'notes': '',
        'items': [{'songId': 'lt-a'}, {'type': 'break', 'label': 'Nghỉ', 'bars': 2, 'bpm': 120, 'click': True}, {'songId': 'lt-b'}, {'songId': 'lt-c'}]}]
    lib['version'] = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime())  # new version → the server rebuilds index.json + song details on start
    LIB.write_text(json.dumps(lib, ensure_ascii=False, indent=2))

backup = LIB.read_bytes()
srv = raw = relay = rtsrv = None
try:
    fixture()
    srv = subprocess.Popen(['node', 'admin/server.mjs'], cwd=ROOT, env={**os.environ, 'BR_CHILD': '1', 'PORT': str(A.port)}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    t0 = time.time()
    while time.time() - t0 < 10:
        line = srv.stdout.readline().decode()
        if 'BandRoom Admin' in line: break
    os.set_blocking(srv.stdout.fileno(), False)
    relay = subprocess.Popen(['node', '-e', RELAY, str(A.port + 1)])  # lan mode too: the Live page's show finder probes PeerJS
    rtsrv = subprocess.Popen(['node', 'tools/mock-realtime.mjs', str(RELAY_PORT), '--lat', '30-100'], cwd=ROOT, stdout=subprocess.DEVNULL)  # every mode: the real Supabase is not reachable from test sandboxes
    import urllib.request
    def rtstat(path='stats'):
        try: return json.loads(urllib.request.urlopen(f'http://127.0.0.1:{RELAY_PORT}/{path}', timeout=3).read())
        except Exception as e: return {'error': str(e)}
    time.sleep(0.3)

    MEASURE = """async () => {
      const A = await import('/app/js/audio.js'); const L = await import('/app/js/live.js');
      const ctx = A.getCtx(); const br = window.__br; const p = br.player(); const ctl = br.songCtl();
      const heard = (c) => { let ts = null; try { ts = ctx.getOutputTimestamp(); } catch {} let perf;
        if (ts && ts.performanceTime > 0 && ts.contextTime > 0) perf = ts.performanceTime + (c - ts.contextTime) * 1000;
        else perf = performance.now() + (c - ctx.currentTime + (ctx.outputLatency || ctx.baseLatency || 0)) * 1000;
        return performance.timeOrigin + perf; };
      const st = L.live.state;
      const o = { path: st.path, song: ctl?.songId || null, view: document.body.dataset.view, role: st.role, connected: st.connected, primary: st.primary, rtt: st.rtt, track: L.live.track ? Math.round(L.live.track.err * 1e4) / 10 : null, clkErr: st.connected && !(st.role === 'leader' && st.mode !== 'lan') ? Math.round((st.offset - performance.timeOrigin) * 100) / 100 : null, ctx: ctx.state, brk: !!document.getElementById('breakov') };
      if (p && p.playing && ctx.currentTime >= p.startCtx) { const c = ctx.currentTime; o.kind = 'audio'; o.pos = p.currentPos(); o.anchor = heard(c) - o.pos * 1000; o.rate = p.rate; }
      else if (ctl?.mm?.running && ctl.mm.now() >= 0) { o.kind = 'click'; o.pos = ctl.mm.now(); o.anchor = heard(ctl.mm.ctxOf(0)); }
      else if (p && p.playing) { o.kind = 'countin'; }
      return o; }"""

    errors = []
    with sync_playwright() as pw:
        br = pw.chromium.launch(args=['--autoplay-policy=no-user-gesture-required', '--disable-features=IntensiveWakeUpThrottling'])
        pages = {}
        shared = None
        def open_page(name, url):
            ctx = br.new_context(viewport={'width': 900, 'height': 900}, service_workers='block')
            ctx.add_init_script(MOCK_PEER.replace('__RELAY__', str(A.port + 1)))
            if True:
                ctx.add_init_script(f"try {{ localStorage.setItem('br.relay.url', 'ws://127.0.0.1:{RELAY_PORT}'); localStorage.setItem('br.live.relay', '{'1' if name in FORCED else '0'}'); }} catch {{}}" + (" window.__noP2P = true;" if name in NOP2P else ''))
            pg = ctx.new_page()
            pg.on('console', lambda m, n=name: errors.append(f'{n}: {m.text}') if m.type == 'error' else None)
            pg.on('pageerror', lambda e, n=name: errors.append(f'{n}: pageerror {e}'))
            pg.on('dialog', lambda d: d.accept())
            pg.goto(url); pages[name] = pg; return pg

        def measure(names=None):
            out = {}
            for n, pg in list(pages.items()):
                if names and n not in names: continue
                try: out[n] = pg.evaluate(MEASURE)
                except Exception as e: out[n] = {'error': str(e)[:120]}
            return out
        def spread(m, kind=None):
            a = {k: v['anchor'] for k, v in m.items() if v.get('anchor') is not None and (kind is None or v.get('kind') == kind)}
            if not a: return {'n': 0, 'spreadMs': None}
            med = sorted(a.values())[len(a) // 2]
            return {'n': len(a), 'spreadMs': round(max(a.values()) - min(a.values()), 2), 'devMs': {k: round(x - med, 2) for k, x in a.items()}}
        def wait(cond, secs=10, step=0.1):
            t = time.time()
            while time.time() - t < secs:
                v = cond()
                if v: return v
                time.sleep(step)
            return cond()
        def leader_count(pg):
            try: return pg.evaluate("async () => (await import('/app/js/live.js')).live.state.members.filter(m => m.role === 'member').length")
            except Exception: return -1

        # --- 1. leader opens the show (LAN), members join
        L0 = open_page('leader', BASE + '/app/#/sync')
        LEAD = '[data-sx="lead"]' if ONLINE else '[data-sx="leadlan"]'
        JOIN = '[data-sx="join"]' if ONLINE else '[data-sx="joinlan"]'
        L0.wait_for_selector(LEAD + ':not([disabled])', timeout=15000)
        L0.click(LEAD)
        L0.wait_for_selector('#lvstart', timeout=10000)
        def join_page(name):
            if ONLINE:
                pg = open_page(name, BASE + '/app/#/sync')
                pg.wait_for_selector(JOIN + ':not([disabled])', timeout=15000); pg.fill('#lvname', name.upper()); pg.click(JOIN)
            else:
                pg = open_page(name, BASE + f'/app/?join=1&name={name.upper()}&inst=#/sync')
                try: pg.click('#tapaudio', timeout=3000)
                except Exception: pass
            return pg
        if RELAYMODE:
            # --- 1b. show discovery from a phone whose direct path is blocked: the relay answers the probe
            pr = open_page('prober', BASE + '/app/#/sync')
            tp = time.time()
            try:
                pr.wait_for_selector('#lvfind.open', timeout=15000)
                R['probe'] = {'found': True, 'secs': round(time.time() - tp, 1), 'text': pr.inner_text('#lvfind')[:80]}
            except Exception as e:
                R['probe'] = {'found': False, 'text': pr.inner_text('#lvfind')[:120] if pr.locator('#lvfind').count() else str(e)[:120]}
            print('probe', R['probe'], flush=True)
            pr.context.close(); del pages['prober']
        tj = time.time()
        for i in range(A.pages): join_page(f'm{i+1}')
        if A.raw:
            raw = subprocess.Popen(['node', '-e', f"""
              const n = {A.raw}; const socks = [];
              for (let i = 0; i < n; i++) {{ const ws = new WebSocket('ws://127.0.0.1:{A.port}/ws'); socks.push(ws);
                ws.onopen = () => {{ ws.send(JSON.stringify({{ t: 'hello', role: 'member', name: 'Raw' + (i + 1), cid: 'raw' + i }}));
                  setInterval(() => ws.send(JSON.stringify({{ t: 'ping', c0: performance.now() }})), 2000);
                  setInterval(() => ws.send(JSON.stringify({{ t: 'status', status: {{ song: null, ready: true, rtt: 1 }} }})), 5000); }};
                ws.onmessage = (e) => {{ const m = JSON.parse(e.data); if (m.t === 'cmd') console.log('raw' + i, m.cmd, m.seq); }}; }}
              setInterval(() => {{}}, 1000);"""], cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        n_expected = A.pages + A.raw
        got = wait(lambda: leader_count(L0) >= n_expected, 20)
        R['join'] = {'members': leader_count(L0), 'expected': n_expected, 'secs': round(time.time() - tj, 1)}
        print('join', R['join'], flush=True)
        members = [n for n in pages if n.startswith('m')]
        wait(lambda: all(v.get('rtt') is not None for v in measure(members).values()), 10)
        R['paths'] = {k: v.get('path') for k, v in measure(members).items()}
        print('paths', R['paths'], flush=True)
        if RELAYMODE: time.sleep(8); rtstat('reset')  # clocks converged (relay pings slow down) → count a steady show

        # --- 2. start the setlist from the top; all devices on song lt-a, playing together
        L0.select_option('#lvsl', 'lt-set')
        L0.click('#lvstart')
        ok = wait(lambda: sum(1 for v in measure().values() if v.get('kind') == 'audio' and v.get('song') == 'lt-a') == len(pages), 12, 0.2)
        time.sleep(1.5)
        m1 = measure(); R['play'] = {**spread(m1, 'audio'), 'allPlaying': bool(ok), 'kinds': {k: v.get('kind') for k, v in m1.items()}}
        time.sleep(3)
        m2 = measure(); R['play+3s'] = {**spread(m2, 'audio'), 'rtt': {k: v.get('rtt') and round(v['rtt']) for k, v in m2.items()}, 'drift': {k: v.get('track') for k, v in m2.items()}, 'clockErrMs': {k: v.get('clkErr') for k, v in m2.items()}}
        print('play', R['play'], R['play+3s'], flush=True)

        # --- 2b. a member switches Hợp âm / Sheet / Lời while the leader plays: chords + sheet follow the leader, Lời is free
        mp = pages[members[0]]
        VIEWS_JS = """() => { const cur = document.querySelector('#sheet .cc-bar.cur'); const hl = document.querySelector('#sheet .score-hl'); return { view: document.body.dataset.view, vm: document.querySelector('[data-vm].on')?.dataset.vm || null,
            bar: cur ? +cur.dataset.bar : null, from: cur ? +cur.dataset.from : null, to: cur ? +cur.dataset.to : null,
            score: !!(hl && hl.style.display === 'block'), lyr: !!document.querySelector('#sheet .lyr'), lyrCur: document.querySelectorAll('#sheet .lyr-sec.cur').length,
            lyfs: document.querySelector('#sheet .lyr')?.style.getPropertyValue('--lyfs') || null, y: Math.round(scrollY), toast: document.getElementById('toast')?.textContent || '' }; }"""
        def vstate(pg): return pg.evaluate(VIEWS_JS)
        def lead_bar():
            v = vstate(L0); return v.get('bar')
        R['memberViews'] = {}
        try:
            mp.wait_for_selector('[data-vm]', timeout=8000)
            mp.evaluate("document.getElementById('toast').textContent = ''")
            for vm in ('lyrics', 'sheet', 'chords', 'lyrics', 'chords'):
                if not mp.locator(f'[data-vm="{vm}"]').count(): R['memberViews'][vm] = 'missing'; continue
                mp.click(f'[data-vm="{vm}"]')
                if vm == 'lyrics':
                    mp.wait_for_selector('#sheet .lyr', timeout=3000)
                    fs0 = vstate(mp)['lyfs']; mp.click('[data-lyfs="2"]'); mp.click('[data-lyfs="2"]'); time.sleep(0.2); fs1 = vstate(mp)['lyfs']
                    mp.click('[data-lyfs="-2"]'); time.sleep(0.2); fs2 = vstate(mp)['lyfs']
                    mp.evaluate("scrollTo(0, 400)"); time.sleep(0.3); y0 = vstate(mp)['y']; mp.mouse.wheel(0, 300); time.sleep(1.5); v = vstate(mp)
                    R['memberViews'].setdefault('lyrics', []).append({'fontUp': fs0 != fs1, 'fontDown': fs1 != fs2, 'scrolledByMember': v['y'] != y0, 'noAutoScroll': v['y'] >= y0 + 200, 'noHighlight': v['lyrCur'] == 0, 'lockToast': '🔒' in v['toast']})
                elif vm == 'sheet':
                    ok_s = wait(lambda: vstate(mp)['score'], 8, 0.1)
                    R['memberViews']['sheet'] = {'playheadShown': bool(ok_s), 'lockToast': '🔒' in vstate(mp)['toast']}
                else:
                    ok_c = wait(lambda: vstate(mp)['bar'], 3, 0.05)
                    v = vstate(mp); lb = lead_bar(); pos = measure([members[0]])[members[0]].get('pos')
                    inside = v['from'] is not None and pos is not None and v['from'] - 0.25 <= pos <= v['to'] + 0.25
                    R['memberViews'].setdefault('chords', []).append({'playheadBack': bool(ok_c), 'bar': v['bar'], 'leaderBar': lb, 'sameBarAsLeader': lb is None or abs((v['bar'] or 0) - lb) <= 1, 'barMatchesAudio': bool(inside), 'lockToast': '🔒' in v['toast']})
            # quick Sheet → Lời: the slow score render must not land on the lyrics page
            mp.click('[data-vm="sheet"]'); mp.click('[data-vm="lyrics"]'); time.sleep(2.5)
            R['memberViews']['fastSwitch'] = mp.evaluate("() => !!document.querySelector('#sheet .lyr') && !document.querySelector('#sheet .score-box')")
            # switcher pinned on top while the playhead scrolls the page (Adam: no scrolling up to switch)
            mp.click('[data-vm="chords"]'); time.sleep(0.5); mp.evaluate("scrollTo(0, document.documentElement.scrollHeight)"); time.sleep(0.4)
            R['memberViews']['switcherPinned'] = mp.evaluate("""() => [...document.querySelectorAll('[data-vm]')].every(b => { const r = b.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.top >= 0 && r.bottom <= innerHeight && t && b.contains(t); })""")
        except Exception as e:
            R['memberViews']['error'] = str(e)[:200]
        mv = R['memberViews']
        R['memberViews']['ok'] = bool(mv.get('fastSwitch') and mv.get('switcherPinned') and mv.get('lyrics') and all(x['fontUp'] and x['fontDown'] and x['noAutoScroll'] and x['noHighlight'] and not x['lockToast'] for x in mv['lyrics'])
            and isinstance(mv.get('sheet'), dict) and mv['sheet']['playheadShown'] and not mv['sheet']['lockToast']
            and mv.get('chords') and all(x['playheadBack'] and x['sameBarAsLeader'] and x['barMatchesAudio'] and not x['lockToast'] for x in mv['chords']))
        print('memberViews', R['memberViews'], flush=True)

        # --- 3. stop
        L0.click('#lbplay')
        stopped = wait(lambda: all(v.get('kind') is None for v in measure().values()), 5)
        R['stop'] = {'allStopped': bool(stopped)}
        print('stop', R['stop'], flush=True)

        # --- 4. start from a bar: leader taps bar 3 (cue), then ▶
        L0.click('.cc-bar[data-bar="3"]')
        time.sleep(0.8)
        L0.click('#lbplay')
        ok = wait(lambda: sum(1 for v in measure().values() if v.get('kind') == 'audio') == len(pages), 10, 0.2)
        time.sleep(1)
        m3 = measure(); pos = [v.get('pos') for v in m3.values() if v.get('pos') is not None]
        R['fromBar3'] = {**spread(m3, 'audio'), 'allPlaying': bool(ok), 'posRange': [round(min(pos), 2), round(max(pos), 2)] if pos else None}
        print('fromBar3', R['fromBar3'], flush=True)

        # --- 5. member leaves and rejoins mid-song (Rời → Vào lại qua mạng nội bộ)
        m1p = pages['m1']
        m1p.goto(BASE + '/app/#/sync'); m1p.wait_for_selector('[data-sx="leave"]', timeout=5000); m1p.click('[data-sx="leave"]')
        time.sleep(1.0)
        left = leader_count(L0)
        m1p.wait_for_selector(JOIN, timeout=5000); m1p.click(JOIN)
        rj = wait(lambda: (lambda v: v.get('kind') == 'audio' and v)(measure(['m1'])['m1']), 8, 0.2)
        time.sleep(1)
        m4 = measure(); R['rejoin'] = {'countWhileLeft': left, 'm1Playing': bool(rj), **spread(m4, 'audio')}
        print('rejoin', R['rejoin'], flush=True)

        # --- 6. late join mid-song (new device)
        late = join_page('late')
        lj = wait(lambda: (lambda v: v.get('kind') == 'audio' and v)(measure(['late'])['late']), 10, 0.2)
        time.sleep(1)
        m5 = measure(); R['lateJoin'] = {'playing': bool(lj), **spread(m5, 'audio')}
        print('lateJoin', R['lateJoin'], flush=True)

        if RELAYMODE:
            st = rtstat(); R['relayMsgs'] = {k: st.get(k) for k in ('secs', 'total', 'avgAll', 'peak1s', 'byT', 'sockets', 'channels', 'errors')}
            R['relayMsgs']['relayMembers'] = sum(1 for v in measure().values() if v.get('path') == 'relay')
            print('relayMsgs', R['relayMsgs'], flush=True)
            # --- 6b. relay server blip: every socket dropped mid-song → reconnect, rejoin, clocks re-measured, still together
            rtstat('kill')
            time.sleep(1)
            okb = wait(lambda: (lambda m: all(v.get('connected') for v in m.values()) and sum(1 for v in m.values() if v.get('path') == 'relay') >= R['relayMsgs']['relayMembers'])(measure()), 25, 0.3)
            time.sleep(2)
            mb = measure(); R['relayBlip'] = {'allBack': bool(okb), 'stillPlaying': sum(1 for v in mb.values() if v.get('kind') == 'audio'), **spread(mb, 'audio'), 'paths': {k: v.get('path') for k, v in mb.items()}}
            print('relayBlip', R['relayBlip'], flush=True)

        # --- 7. auto-advance: let lt-a end → 2-bar break → lt-b → lt-c (click only) — all devices together
        brk = wait(lambda: sum(1 for v in measure().values() if v.get('brk')) >= len(pages) - 1, 50, 0.2)
        R['break'] = {'devicesShowingBreak': sum(1 for v in measure().values() if v.get('brk'))}
        okb = wait(lambda: sum(1 for v in measure().values() if v.get('kind') == 'audio' and v.get('song') == 'lt-b') == len(pages), 12, 0.2)
        time.sleep(1)
        m6 = measure(); R['nextSong'] = {'allOnB': bool(okb), **spread(m6, 'audio'), 'songs': sorted(set(str(v.get('song')) for v in m6.values()))}
        print('advance', R['break'], R['nextSong'], flush=True)
        okc = wait(lambda: sum(1 for v in measure().values() if v.get('kind') == 'click' and v.get('song') == 'lt-c') == len(pages), 20, 0.2)
        time.sleep(1.5)
        m7 = measure(); R['clickSong'] = {'allOnC': bool(okc), **spread(m7, 'click'), 'kinds': sorted(set(str(v.get('kind')) for v in m7.values()))}
        print('clickSong', R['clickSong'], flush=True)
        wait(lambda: all(v.get('kind') is None for v in measure().values()), 15)

        # --- 8. leader reload mid-song: start lt-a again, reload the leader page, band keeps going, leader resumes in place
        L0.goto(BASE + '/app/#/sync'); L0.wait_for_selector('#lvstart', timeout=10000)
        L0.select_option('#lvsl', 'lt-set'); L0.click('#lvstart')
        wait(lambda: sum(1 for v in measure().values() if v.get('kind') == 'audio') == len(pages), 12, 0.2)
        time.sleep(1)
        L0.reload()
        okr = wait(lambda: (lambda v: v.get('kind') == 'audio' and v.get('role') == 'leader' and v)(measure(['leader'])['leader']), 15, 0.2)
        time.sleep(1)
        m8 = measure(); R['leaderReload'] = {'leaderResumed': bool(okr), **spread(m8, 'audio'), 'membersStillPlaying': sum(1 for k, v in m8.items() if k != 'leader' and v.get('kind') == 'audio')}
        print('leaderReload', R['leaderReload'], flush=True)

        if ONLINE:
            # --- 9/10 online: the room id is unique → a second Leader tab cannot open it while the first is there; when the first
            # leaves, the second gets the id (new room) and members follow it
            L2 = open_page('leader2', BASE + '/app/#/sync')
            L2.wait_for_selector(LEAD + ':not([disabled])', timeout=15000); L2.click(LEAD)
            time.sleep(2)
            R['secondLeader'] = {'leader2': {k: measure(['leader2'])['leader2'].get(k) for k in ('role', 'connected')}, 'leader2Error': L2.evaluate("async () => (await import('/app/js/live.js')).live.state.error")}
            okb2 = wait(lambda: sum(1 for k, v in measure().items() if v.get('song') == 'lt-b' and v.get('kind') == 'audio') >= len(pages) - 1, 60, 0.3)
            m9 = measure(); R['secondLeader'].update({'advancedToB': bool(okb2), **spread({k: v for k, v in m9.items() if k != 'leader2'}, 'audio')})
            print('secondLeader', R['secondLeader'], flush=True)
            L0.context.close(); del pages['leader']
            time.sleep(1.5)
            still = sum(1 for k, v in measure().items() if k != 'leader2' and v.get('kind') in ('audio', 'click'))
            took = wait(lambda: measure(['leader2'])['leader2'].get('connected') and leader_count(L2) >= len(pages) - 1, 40, 0.5)
            R['handover'] = {'membersKeptPlaying': still, 'leader2OpenedRoom': bool(took), 'membersOnLeader2': leader_count(L2)}
            print('handover', R['handover'], flush=True)
            if RELAYMODE:
                # --- 10b. steady show on the new Leader: what a long show costs on the Supabase quota (clocks converged)
                L2.goto(BASE + '/app/#/sync'); L2.wait_for_selector('#lvstart', timeout=10000)
                L2.select_option('#lvsl', 'lt-set'); L2.click('#lvstart')
                time.sleep(40); rtstat('reset'); time.sleep(15); st = rtstat(); ms = measure()  # 40 s: past the 1.5 s ping phase after reconnecting
                nrel = sum(1 for v in ms.values() if v.get('path') == 'relay')
                R['relaySteady'] = {'secs': st.get('secs'), 'total': st.get('total'), 'msgsPerSec': st.get('avgAll'), 'relayMembers': nrel, 'perMemberPerSec': round((st.get('avgAll') or 0) / max(1, nrel), 2), 'byT': st.get('byT'), **spread(ms, 'audio')}
                print('relaySteady', R['relaySteady'], flush=True)
                R['relayLog'] = {n: pages[n].evaluate("async () => (await import('/app/js/live.js')).live.log.slice(-8)") for n in ('m1', 'm4', 'm5') if n in pages}
                print('relayLog', R['relayLog'], flush=True)
            L2.context.close(); del pages['leader2']
            bar = lambda: pages['m2'].evaluate("() => document.querySelector('.lb-meta')?.textContent || document.body.dataset.view")
            tg = time.time(); wait(lambda: 'kết nối' in bar(), 20 if RELAYMODE else 12, 0.3)  # data channel close, or the ping watchdog (relay: ping every 10 s + 6.5 s)
            R['leaderGone'] = {'memberBar': bar(), 'detectedAfterS': round(time.time() - tg, 1)}
            print('leaderGone', R['leaderGone'], flush=True)
        else:
            # --- 9. second leader tab: not primary; the chain still advances exactly once
            L2 = open_page('leader2', BASE + '/app/#/sync')
            L2.wait_for_selector('[data-sx="leadlan"]', timeout=15000); L2.click('[data-sx="leadlan"]')
            wait(lambda: measure(['leader2'])['leader2'].get('role') == 'leader', 5)
            R['secondLeader'] = {'leader2': {k: measure(['leader2'])['leader2'].get(k) for k in ('role', 'primary')}, 'leader1Primary': measure(['leader'])['leader'].get('primary')}
            okb2 = wait(lambda: sum(1 for k, v in measure().items() if v.get('song') == 'lt-b' and v.get('kind') == 'audio') >= len(pages) - 1, 60, 0.3)
            m9 = measure(); R['secondLeader'].update({'advancedToB': bool(okb2), **spread({k: v for k, v in m9.items() if k != 'leader2'}, 'audio')})
            print('secondLeader', R['secondLeader'], flush=True)

            # --- 10. primary leader leaves mid-song: leader2 becomes primary and keeps chaining to lt-c
            L0.context.close(); del pages['leader']
            prim = wait(lambda: measure(['leader2'])['leader2'].get('primary') is True, 5)
            okc2 = wait(lambda: sum(1 for v in measure().values() if v.get('song') == 'lt-c' and v.get('kind') == 'click') >= len(pages) - 1, 30, 0.3)
            m10 = measure(); R['handover'] = {'leader2Primary': bool(prim), 'chainContinued': bool(okc2), **spread(m10, 'click')}
            print('handover', R['handover'], flush=True)

            # --- 11. last leader leaves: members show "Leader mất kết nối…", no errors
            L2.context.close(); del pages['leader2']
            time.sleep(1.5)
            R['leaderGone'] = {'memberBar': pages['m2'].evaluate("() => document.querySelector('.lb-meta')?.textContent || document.body.dataset.view")}
            print('leaderGone', R['leaderGone'], flush=True)
        br.close()

    R['consoleErrors'] = errors
    print('consoleErrors', len(errors), errors[:10], flush=True)
finally:
    if raw: raw.terminate()
    if relay: relay.terminate()
    if rtsrv: rtsrv.terminate()
    if srv: srv.send_signal(signal.SIGTERM)
    if not A.keep:
        LIB.write_bytes(backup)
        for d in ('lt-a', 'lt-b', 'lt-c'): shutil.rmtree(CONTENT / 'songs' / d, ignore_errors=True)
if A.json: Path(A.json).write_text(json.dumps(R, indent=2))
print('\nRESULT', json.dumps(R, indent=2))
