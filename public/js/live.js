// BandRoom Live Sync client.
// Two transports, same protocol:
//  - 'online' (default): WebRTC peer-to-peer via PeerJS. The Leader's own browser is the room + clock server (hub).
//    Works from the normal app link (https), over 4G or any Wi-Fi; needs internet only to find each other.
//    Relay fallback: phones on mobile data (carrier NAT) often cannot open a direct link. When the library has the band's
//    Supabase project (lib.cloud), the hub also listens on Supabase Realtime Broadcast (relay.js) and a member whose
//    direct link does not open within ~6 s goes through it instead ("qua máy chủ"). Channels: br-<code> (knock / probe /
//    claim, only while connecting) and br-<code>-<cid>-<nonce> per member connection (all member↔leader traffic).
//  - 'lan': WebSocket to the Admin server on the Leader's Mac (no internet needed; open the app from the Mac's address).
// Room clock = wall-anchored monotonic ms (performance.timeOrigin + performance.now() on the server / hub), so scheduled
// times stay valid across reconnects, a server restart or a Leader page reload. Commands carry {epoch, seq}: replays after
// a reconnect are skipped if already run; a new epoch (another room / Leader device) resets the clock.
import { getCtx } from './audio.js';
import { ClockSync, StatusGate, presencePolicy, cmdKey } from './clock.js';
import { Realtime, realtimeUrl } from './relay.js';
import { cloudCfg } from './cloud.js';

export const live = new EventTarget();
const clock = new ClockSync();
// (exposed for diagnostics / tests)
const gate = new StatusGate();
const gateRelay = new StatusGate({ every: 20000, errStep: 5, minGap: 5000 });
live.clock = clock;
const st = live.state = {
  connected: false, role: null, id: null, want: null, mode: null, primary: true, path: null, relay: null,
  offset: 0, rtt: null, members: [], lastCmd: null, error: '', epoch: null, lastSeq: 0,
  sound: localStorage.getItem('br.live.sound') !== '0',
  manualMs: +localStorage.getItem('br.live.lat') || 0,
};
const emit = (type, detail) => live.dispatchEvent(new CustomEvent(type, { detail }));
const hubNow = () => performance.timeOrigin + performance.now();
// one id per tab: a reconnecting tab replaces its own stale entry on the server / hub instead of showing twice
const cid = (() => { try { let v = sessionStorage.getItem('br.live.cid'); if (!v) { v = Math.random().toString(36).slice(2, 12); sessionStorage.setItem('br.live.cid', v); } return v; } catch { return Math.random().toString(36).slice(2, 12); } })();

export const liveAvailable = () => !/github\.io$/.test(location.hostname) && location.protocol !== 'file:'; // LAN server reachable on this origin
export const isLocalHost = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
export const isActive = () => !!st.want;
const isHub = () => st.role === 'leader' && st.mode !== 'lan';
// true once the clock offset to the room clock is estimated (the online Leader *is* the clock)
export const clockReady = () => !st.want || isHub() || clock.ready;
// only the primary Leader chains the setlist (a second Leader tab / device just sends commands)
export const isPrimary = () => st.role === 'leader' && st.primary !== false;
// how far ahead to schedule a start so the slowest member still gets it in time
export function leadMs(base = 1500) {
  const mem = st.members.filter(m => m.role === 'member');
  const worst = Math.max(0, ...mem.map(m => +m.status?.rtt || 0));
  // relay members: the server hop adds jitter spikes well above the best round trip → a little more headroom
  const relay = mem.some(m => m.status?.via === 'relay');
  return Math.max(base, Math.round(worst * (relay ? 4 : 3) + (relay ? 800 : 400)), relay ? 2000 : 0);
}
// Without Live Sync the clock is the AudioContext itself (exact for single-device setlist chaining)
const localClock = () => !st.want;
export function serverNow() { return localClock() ? getCtx().currentTime * 1000 : performance.now() + st.offset; }

export function ctxTimeForServer(serverMs) {
  if (localClock()) return serverMs / 1000;
  const ctx = getCtx();
  const localPerf = serverMs - st.offset - st.manualMs;
  let ts = null; try { ts = ctx.getOutputTimestamp && ctx.getOutputTimestamp(); } catch {}
  if (ts && ts.performanceTime > 0 && ts.contextTime > 0) return ts.contextTime + (localPerf - ts.performanceTime) / 1000;
  return ctx.currentTime + (localPerf - performance.now()) / 1000 - (ctx.outputLatency || ctx.baseLatency || 0);
}

// inverse of ctxTimeForServer: clock time (ms) at which AudioContext time ctxT is heard
export function serverForCtx(ctxT) {
  if (localClock()) return ctxT * 1000;
  const ctx = getCtx();
  let ts = null; try { ts = ctx.getOutputTimestamp && ctx.getOutputTimestamp(); } catch {}
  let localPerf;
  if (ts && ts.performanceTime > 0 && ts.contextTime > 0) localPerf = ts.performanceTime + (ctxT - ts.contextTime) * 1000;
  else localPerf = performance.now() + (ctxT - ctx.currentTime + (ctx.outputLatency || ctx.baseLatency || 0)) * 1000;
  return localPerf + st.offset + st.manualMs;
}

/* ---------------- room logic (runs in the Leader's browser for 'online' mode) ---------------- */
const ROOM_KEY = 'br.live.room';
class Room {
  constructor(deliverLocal, code) {
    this.clients = new Map(); this.local = deliverLocal; this.code = code; this.recent = new Map(); this.pres = presencePolicy();
    let saved = null; try { saved = JSON.parse(sessionStorage.getItem(ROOM_KEY)); } catch {}
    // Leader reloaded the page mid-show: same room (epoch, seq, last commands), members reconnect and carry on
    if (saved && saved.code === code && Date.now() - saved.t < 12 * 3600e3) { this.epoch = saved.epoch; this.seq = saved.seq; this.state = saved.state; this.restored = true; }
    else { this.epoch = Math.random().toString(36).slice(2, 10); this.seq = 0; this.state = { load: null, transport: null, brk: null }; }
    this.hb = setInterval(() => this.heartbeat(), 5000);
  }
  persist() { try { sessionStorage.setItem(ROOM_KEY, JSON.stringify({ code: this.code, epoch: this.epoch, seq: this.seq, state: this.state, t: Date.now() })); } catch {} }
  replay() { return [this.state.load, this.state.brk, this.state.transport].filter(Boolean).sort((a, b) => a.seq - b.seq); }
  presence(membership = false) {
    this.pres.poke(membership, (joined) => {
      const list = [{ id: 'leader', role: 'leader', primary: true, name: this.leaderName, inst: this.leaderInst, status: this.leaderStatus || {} },
        ...[...this.clients.values()].filter(c => c.hello).map(c => ({ id: c.id, role: 'member', name: c.name, inst: c.inst, status: c.status || {} }))];
      const json = JSON.stringify(list); const t = hubNow(); let stale = false;
      for (const c of this.clients.values()) {
        if (!c.hello || c.presJson === json) continue;
        if (!this.pres.due(c, joined, json, t)) { stale = true; continue; }
        if (c.send({ t: 'presence', list }, true)) { c.presJson = json; c.presAt = t; } else stale = true;
      }
      if (json !== this.localJson) { this.localJson = json; this.local({ t: 'presence', list }); }
      return stale;
    });
  }
  broadcast(msg) { for (const c of this.clients.values()) if (c.hello) c.send(msg); this.local(msg); }
  handle(c, m, rx) {
    c.lastRx = hubNow();
    if (!m || typeof m !== 'object') return;
    if (m.t === 'ping') { const s2 = hubNow(); return c.send({ t: 'pong', c0: m.c0, s: rx > 0 && rx <= s2 && s2 - rx < 1000 ? rx : s2, s2 }); }
    if (m.t === 'hb') return;
    if (m.t === 'probe') { // a member's Live page asking "is a show open?" — answer and hang up (not a member)
      c.send({ t: 'probeinfo', leader: this.leaderName || 'Leader', n: [...this.clients.values()].filter(o => o.hello).length });
      setTimeout(() => c.close(), 300); return;
    }
    if (m.t === 'hello') {
      if (m.cid) for (const o of this.clients.values()) if (o !== c && o.cid === m.cid) o.close();
      Object.assign(c, { hello: true, cid: String(m.cid || '').slice(0, 40), name: String(m.name || '').slice(0, 40) || 'Thành viên', inst: String(m.inst || '').slice(0, 20) });
      c.send({ t: 'welcome', id: c.id, role: 'member', s: hubNow(), epoch: this.epoch });
      for (const x of this.replay()) c.send(x);
      this.presence(true); return;
    }
    if (m.t === 'status' && c.hello) { const s = m.status && typeof m.status === 'object' ? m.status : {}; if (JSON.stringify(s).length <= 2000) { c.status = s; this.presence(); } }
  }
  leaderCmd(m) {
    const key = cmdKey(m); const t = hubNow();
    if (key) { for (const [k, at] of this.recent) if (t - at > 15000) this.recent.delete(k); if (this.recent.has(key)) return; this.recent.set(key, t); }
    const out = { ...m, t: 'cmd', seq: ++this.seq, epoch: this.epoch, from: this.leaderName, s: t };
    const S = this.state;
    if (m.cmd === 'load') { S.load = out; S.transport = null; S.brk = null; }
    if (m.cmd === 'play') S.transport = out;
    if (m.cmd === 'stop') { S.transport = out; S.brk = null; }
    if (m.cmd === 'break') S.brk = out;
    if (m.cmd === 'cue') { S.load = { ...out, cmd: 'load' }; S.transport = out; S.brk = null; }
    if (m.cmd === 'end') { S.load = S.transport = S.brk = null; }
    this.persist();
    this.broadcast(out);
  }
  // data channels notice a vanished phone only after a long ICE timeout: drop members silent for 20 s
  heartbeat() {
    const t = hubNow();
    for (const c of [...this.clients.values()]) { if (t - c.lastRx > (c.timeout || 20000)) c.close(); else c.send({ t: 'hb' }, true); }
  }
  stop() { clearInterval(this.hb); this.pres.stop(); for (const c of [...this.clients.values()]) c.close(); this.relay?.stop(); this.relay = null; }
}

/* ---------------- relay (Supabase Realtime Broadcast) ---------------- */
// test / diagnostics override: localStorage br.relay.url = 'ws://127.0.0.1:8800' (a mock server) or 'off'
export function relayCfg() {
  let o = ''; try { o = localStorage.getItem('br.relay.url') || ''; } catch {}
  if (o === 'off') return null;
  const c = cloudCfg();
  if (o) return { url: o, key: c?.anon || 'test-anon' };
  return c ? { url: c.url, key: c.anon } : null;
}
export const relayForced = () => { try { return localStorage.getItem('br.live.relay') === '1'; } catch { return false; } };
export function setRelayForced(on) { try { localStorage.setItem('br.live.relay', on ? '1' : '0'); } catch {} }
let RT = null;
function realtime(rc) {
  const url = realtimeUrl(rc.url, rc.key);
  if (!RT || RT.closed || RT.url !== url) { RT = new Realtime(url, rc.key); live.rt = RT; }
  return RT;
}
const chanCode = (code) => String(code).toLowerCase().replace(/[^a-z0-9]/g, '');
const rid = () => Math.random().toString(36).slice(2, 8);

// Leader side: listen on br-<code>; a member knocks with its own channel name → subscribe to it and wrap it as a Room
// client (same hello / welcome / replay / dedupe / presence / timeout logic as WebRTC members).
// One hub per show: a starting hub first "claims" the main channel; a live hub answers "taken".
function relayHub(room, rc, code, on) {
  const rt = realtime(rc); const hid = rid(); const subs = new Map(); const main = 'br-' + chanCode(code);
  let active = false, stopped = false, claimT = 0, probeT = 0;
  const claim = () => {
    clearTimeout(claimT); if (stopped || active) return;
    let taken = false; hub.taken = () => { taken = true; };
    mainCh.send({ t: 'claim', hid });
    claimT = setTimeout(() => {
      if (stopped || active) return;
      if (taken) { on.state('taken'); claimT = setTimeout(claim, 5000); return; }
      active = true; on.state('on');
    }, 1500);
  };
  const accept = (name) => {
    if (typeof name !== 'string' || !name.startsWith(main + '-') || name.length > 90 || !/^[a-z0-9-]+$/.test(name)) return;
    const had = subs.get(name);
    if (had) { if (had.ch.joined) had.ch.send({ t: 'open' }); return; } // knock repeated before our "open" arrived
    if (subs.size >= 60) return;
    const key = 'relay:' + name; const e = { dead: false };
    const c = e.c = {
      id: name.slice(-8), relay: true, gap: 20000, timeout: 35000, lastRx: hubNow(), // quiet link: pings every 10 s
      send: (o) => (o.t === 'hb' ? true : e.ch.send(o)), // member pings keep the link alive: no hub heartbeats on relay
      close: () => {
        if (e.dead) return; e.dead = true; e.ch.send({ t: 'bye' }); e.ch.leave(); if (subs.get(name) === e) subs.delete(name);
        if (room.clients.get(key) === c && room.clients.delete(key)) room.presence(true);
      },
    };
    e.ch = rt.channel(name, { onjoin: () => e.ch.send({ t: 'open' }), onmsg: (m, rx) => { if (!e.dead) room.handle(c, m, rx > 0 ? performance.timeOrigin + rx : 0); } });
    subs.set(name, e); room.clients.set(key, c);
  };
  const mainCh = rt.channel(main, {
    onjoin: () => claim(),
    onmsg: (m) => {
      if (!m || typeof m !== 'object' || stopped) return;
      if (m.t === 'taken' && m.hid === hid) { hub.taken?.(); return; }
      if (!active) return;
      if (m.t === 'claim' && m.hid !== hid) { mainCh.send({ t: 'taken', hid: m.hid }); return; }
      if (m.t === 'knock') { accept(m.ch); return; }
      if (m.t === 'probe' && !probeT) probeT = setTimeout(() => { // several phones probing at once → one answer
        probeT = 0; mainCh.send({ t: 'probeinfo', leader: room.leaderName || 'Leader', n: [...room.clients.values()].filter(o => o.hello).length });
      }, 250);
    },
    onerror: (r) => on.state(rt.denied ? 'denied' : 'err', r),
  });
  const unState = rt.onState((up) => { if (!stopped && !up) on.state('err'); else if (!stopped && up && active) on.state('on'); });
  const hub = {
    get active() { return active; },
    bye() { for (const e of subs.values()) e.ch.send({ t: 'bye' }); },
    stop() { stopped = true; clearTimeout(claimT); clearTimeout(probeT); for (const e of [...subs.values()]) e.c.close(); mainCh.leave(); unState(); },
  };
  return hub;
}
// the Leader page is closing / reloading: tell relay members now (they reconnect at once instead of after the ping watchdog)
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { try { live.room?.relay?.bye(); } catch {} });

/* ---------------- transports ---------------- */
let T = null; // { send(obj), close() } — current transport; callbacks of an old one are ignored
let pingTimer = null, watchTimer = null, retryTimer = null, pingN = 0, outstanding = null, tries = 0, helloAt = 0;
let peerReady = null;
const loadPeer = () => peerReady ||= new Promise((res, rej) => {
  if (window.Peer) return res(window.Peer);
  const s = document.createElement('script'); s.src = new URL('../vendor/peerjs.min.js', import.meta.url).href;
  s.onload = () => res(window.Peer); s.onerror = () => { peerReady = null; rej(new Error('peerjs')); }; document.head.appendChild(s);
});
/* ---- "is a show open?" for the member's Live page: one quiet peer, a short data connection every few seconds ---- */
let probePeer = null, probeCh = null, probeWait = null, probeVia = null;
// both paths at once; the first that finds the Leader wins. relay-only answer (direct path blocked) → joining goes
// straight through the relay instead of waiting for the direct link to time out.
export async function probeShow(code) {
  if (!code) return { open: false };
  const rc = relayCfg();
  const p2p = probeP2P(code).catch(() => ({ open: false, err: 'lib' }));
  if (!rc) return p2p;
  const rel = probeRelay(code, rc);
  Promise.all([p2p, rel]).then(([a, b]) => { probeVia = a.open ? 'p2p' : b.open ? 'relay' : null; });
  return new Promise((res) => {
    const out = [null, null];
    [p2p, rel].forEach((p, i) => p.then((r) => {
      out[i] = r;
      if (r.open) return res({ ...r, via: i ? 'relay' : 'p2p' });
      if (!out[0] || !out[1]) return;
      const [a, b] = out;
      if (a.unsure) return res(a); // the room id exists at the broker (older Leader app without relay?)
      if (b.err && a.err) return res({ open: false, err: 'net' });
      res({ open: false });
    }));
  });
}
function probeRelay(code, rc) {
  const name = 'br-' + chanCode(code);
  if (!probeCh || probeCh.left || probeCh.name !== name || probeCh.rt.closed) {
    try { probeCh?.leave(); } catch {}
    probeCh = realtime(rc).channel(name, { onmsg: (m) => { if (m?.t === 'probeinfo') probeWait?.(m); } });
  }
  const ch = probeCh;
  return new Promise((res) => {
    let done = false, sentAt = 0; const t0 = Date.now();
    const fin = (r) => { if (done) return; done = true; clearInterval(iv); if (probeWait === wait) probeWait = null; res(r); };
    const wait = (m) => fin({ open: true, leader: m.leader, n: m.n });
    probeWait = wait;
    let first = 0; // ask again every 1.5 s for up to ~6 s: a Leader opening right now is seen within a second or two
    const iv = setInterval(() => {
      if (ch.left) return fin({ open: false, err: 'relay' });
      if (ch.joined && Date.now() - sentAt >= 1500) { if (!first) first = Date.now(); if (Date.now() - first < 6000) { sentAt = Date.now(); ch.send({ t: 'probe' }); } }
      if (first && Date.now() - first > 7000) fin({ open: false });
      else if (!first && Date.now() - t0 > 6000) fin({ open: false, err: 'relay' });
    }, 100);
  });
}
async function probeP2P(code) {
  let Peer; try { Peer = await loadPeer(); } catch { return { open: false, err: 'lib' }; }
  if (!probePeer || probePeer.destroyed) {
    probePeer = new Peer({ debug: 0 });
    await new Promise((res) => { probePeer.once('open', res); probePeer.once('error', res); setTimeout(res, 8000); });
  }
  if (probePeer.disconnected && !probePeer.destroyed) { try { probePeer.reconnect(); } catch {} await new Promise(r => setTimeout(r, 800)); }
  if (!probePeer.open) return { open: false, err: 'net' };
  return new Promise((res) => {
    let done = false, conn = null;
    const fin = (r) => { if (done) return; done = true; probePeer?.off?.('error', onErr); try { conn?.close(); } catch {} res(r); };
    const onErr = (e) => { if (e?.type === 'peer-unavailable') fin({ open: false }); };
    probePeer.on('error', onErr);
    conn = probePeer.connect(roomPeerId(code), { reliable: true, serialization: 'json', metadata: { probe: 1 } });
    conn.on('open', () => { try { conn.send({ t: 'probe' }); } catch {} setTimeout(() => fin({ open: true }), 2500); }); // older leaders don't answer: still open
    conn.on('data', (m) => { if (m?.t === 'probeinfo') fin({ open: true, leader: m.leader, n: m.n }); });
    setTimeout(() => fin({ open: false, unsure: true }), 7000); // room exists but no direct path, or broker slow
  });
}
export function stopProbe() { try { probePeer?.destroy(); } catch {} probePeer = null; try { probeCh?.leave(); } catch {} probeCh = null; }

export const roomPeerId = (code) => 'bandroom-' + String(code).toLowerCase().replace(/[^a-z0-9]/g, '');

// receive time of the message being handled = its event timestamp (taken before it waited behind other main-thread work)
function stampRx(conn, set) {
  const dc = conn?.dataChannel; if (!dc || typeof dc !== 'object') return;
  const prev = dc.onmessage; // PeerJS's own handler is added with addEventListener later, so this runs first
  dc.onmessage = function (e) { set(e.timeStamp); if (typeof prev === 'function') try { prev.call(this, e); } catch {} };
}
function setOffset() { st.offset = clock.offset; st.rtt = clock.rtt; }
function onMessage(m, rx) {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'pong') {
    outstanding = null;
    const now = performance.now(); const c1 = rx > 0 && rx >= m.c0 && rx <= now ? rx : now;
    if (clock.add(m.c0, m.s, c1, m.s2)) { setOffset(); emit('clock'); }
    return;
  }
  if (m.t === 'hb') { T?.send({ t: 'hb' }); return; }
  if (m.t === 'welcome') {
    if (st.epoch && m.epoch && m.epoch !== st.epoch) { // another room / Leader device: old times and sequence numbers mean nothing
      clock.reset(); stopDrift(); st.lastSeq = 0;
    }
    if (m.epoch) st.epoch = m.epoch;
    st.role = m.role; st.id = m.id; st.primary = m.primary !== false; tries = 0;
    if (helloAt && clock.add(helloAt, m.s, performance.now())) setOffset(); // hello→welcome is a clock sample too
    emit('change'); return;
  }
  if (m.t === 'role') { st.primary = m.primary !== false; emit('primary', st.primary); emit('change'); return; }
  if (m.t === 'presence') { st.members = Array.isArray(m.list) ? m.list : []; emit('presence'); return; }
  if (m.t === 'error') { st.error = m.error; emit('change'); return; }
  if (m.t === 'cmd') {
    if (m.epoch && m.seq != null) {
      if (m.epoch === st.epoch && m.seq <= st.lastSeq) return; // replay of something already run (reconnect)
      st.epoch = m.epoch; st.lastSeq = m.seq;
    }
    st.lastCmd = m; emit('cmd', m);
  }
}
function pingTick() {
  if (!T || T.hub) return;
  const t = performance.now();
  if (outstanding != null && t - outstanding > 6000) { note('ping timeout'); T.lost?.(); return; } // no answer for 6 s: the link is dead even if the socket says open
  if (outstanding == null) outstanding = t;
  T.send({ t: 'ping', c0: t });
  pingTimer = setTimeout(pingTick, clock.pingDelay(++pingN, !!T.relay));
  // slow relay cadence: notice a vanished Leader ~6.5 s after an unanswered ping, not at the next ping 10 s later
  clearTimeout(watchTimer);
  if (T.relay) { const my = T; watchTimer = setTimeout(() => { if (T === my && outstanding != null && performance.now() - outstanding > 6000) { note('ping timeout'); my.lost?.(); } }, 6500); }
}
// relay: jittery server hop and slow cadence → keep more samples (24 ≈ 4 min at 10 s) so the lowest-delay ones survive
function startPings() { clearTimeout(pingTimer); pingN = 0; outstanding = null; clock.max = T?.relay ? 24 : 16; pingTick(); }

// The tab was in a show and got reloaded (crash, update, accidental pull-to-refresh): rejoin the same way.
const WANT_KEY = 'br.live.want';
export function savedSession() {
  try { const v = JSON.parse(sessionStorage.getItem(WANT_KEY)); return v && Date.now() - v.t < 12 * 3600e3 ? v.opts : null; } catch { return null; }
}

/** connect({ role: 'leader'|'member', name, inst, mode: 'online'|'lan', code }) */
export async function connect(opts) {
  disconnect(true);
  try { sessionStorage.setItem(WANT_KEY, JSON.stringify({ opts, t: Date.now() })); } catch {}
  st.want = opts; st.error = ''; st.mode = opts.mode || 'online'; tries = 0; preferRelay = false;
  emit('change');
  return open(opts);
}
function open(opts) {
  closeT();
  if (st.mode === 'lan') return connectLan(opts);
  return connectOnline(opts);
}
function closeT() { clearTimeout(pingTimer); const t = T; T = null; try { t?.close(); } catch {} if (live.room && t?.hub) live.room = null; }
let preferRelay = false; // this tab only got in through the relay (direct link blocked): reconnect that way first

function connectLan(opts) {
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  let ws; try { ws = new WebSocket(url); } catch (e) { st.error = e.message; emit('change'); return; }
  let opened = false;
  const my = T = {
    send: (o) => { try { if (ws.readyState === 1) ws.send(JSON.stringify(o)); } catch {} },
    close: () => { clearTimeout(my.to); ws.onclose = ws.onerror = ws.onmessage = null; try { ws.close(); } catch {} },
    lost: () => lost(my),
  };
  my.to = setTimeout(() => { if (!opened) lost(my); }, 8000);
  ws.onopen = () => { opened = true; clearTimeout(my.to); st.connected = true; st.error = ''; st.path = 'lan'; helloAt = performance.now(); my.send({ t: 'hello', role: opts.role, name: opts.name, inst: opts.inst, cid }); gate.last = null; startPings(); emit('change'); };
  ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } onMessage(m, ev.timeStamp); };
  ws.onerror = () => { if (!opened) { st.error = 'Không thấy server Live Sync ở ' + location.host + '. Nếu đây là Mac của Leader: tắt Admin (Ctrl+C trong Terminal) rồi chạy lại npm run admin.'; emit('change'); } };
  ws.onclose = () => lost(my);
}

const NO_RELAY = ' (Chưa có đường dự phòng qua máy chủ: Admin cần bật "Kho bài online" (Supabase) rồi Publish.)';
async function connectOnline(opts) {
  if (!opts.code) { st.error = 'Chưa có mã buổi diễn — Leader cần Publish thư viện từ Admin.'; emit('change'); return; }
  const rc = relayCfg();
  if (opts.role !== 'leader' && rc && (relayForced() || preferRelay || probeVia === 'relay')) return connectRelay(opts, rc);
  let Peer; try { Peer = await loadPeer(); } catch {
    if (st.want !== opts) return;
    if (opts.role === 'leader' && rc) return openHub(null, roomPeerId(opts.code), opts, 0);
    if (rc) return connectRelay(opts, rc);
    st.error = 'Không tải được thư viện kết nối'; emit('change'); lost(null); return;
  }
  if (st.want !== opts) return; // cancelled while loading
  const roomId = roomPeerId(opts.code);
  if (opts.role === 'leader') return openHub(Peer, roomId, opts, 0);
  const peer = new Peer({ debug: 0 });
  let conn = null, opened = false;
  const my = T = {
    send: (o) => { try { if (conn?.open) conn.send(o); } catch {} },
    close: () => { clearTimeout(my.to); try { peer.destroy(); } catch {} },
    lost: () => lost(my),
  };
  // direct link failed before opening → go through the relay (if the band has one), else retry with backoff
  const fail = (msg, natBlocked) => {
    if (T !== my) return;
    if (rc) { if (natBlocked) preferRelay = true; connectRelay(opts, rc); return; }
    st.error = msg + (natBlocked ? NO_RELAY : ''); emit('change'); lost(my);
  };
  my.to = setTimeout(() => { // broker or ICE never answered (with a relay: give the direct link ~6 s, then switch)
    if (conn?.open) return;
    if (peer.open && conn) fail('Không nối thẳng được tới máy Leader (mạng đang chặn kết nối trực tiếp). Thử cho điện thoại và Leader cùng một Wi-Fi, hoặc đổi qua lại 4G/Wi-Fi — app tự thử lại.', true);
    else fail('Không tới được máy chủ kết nối — kiểm tra internet (4G hoặc Wi-Fi có mạng). App tự thử lại.', false);
  }, rc ? 6000 : 15000);
  peer.on('open', () => {
    if (T !== my) return;
    conn = peer.connect(roomId, { reliable: true, serialization: 'json' });
    let rx = 0; const takeRx = () => { const r = rx; rx = 0; return r; };
    conn.on('open', () => { if (T !== my) return; opened = true; stampRx(conn, (t) => { rx = t; }); clearTimeout(my.to); st.connected = true; st.error = ''; st.path = 'p2p'; helloAt = performance.now(); my.send({ t: 'hello', role: 'member', name: opts.name, inst: opts.inst, cid }); gate.last = null; startPings(); emit('change'); });
    conn.on('data', (m) => { if (T === my) onMessage(m, takeRx()); });
    const down = () => { if (T !== my) return; if (!opened) fail('Không nối thẳng được tới máy Leader (mạng đang chặn kết nối trực tiếp). Thử cho điện thoại và Leader cùng một Wi-Fi — app tự thử lại.', true); else lost(my); };
    conn.on('close', down); conn.on('error', down);
  });
  peer.on('error', (e) => {
    if (T !== my) return;
    const net = ['network', 'server-error', 'socket-error'].includes(e.type);
    // the Leader may be reachable through the relay only (its PeerJS broker blocked). Not on the first miss: a Leader page
    // that is reloading frees its id in a few seconds, and a phone that can go direct should stay direct.
    if (!conn?.open && rc && (net || (e.type === 'peer-unavailable' && tries >= 2))) { connectRelay(opts, rc); return; }
    st.error = e.type === 'peer-unavailable' ? 'Leader chưa mở buổi diễn. Đợi Leader bấm "Làm Leader" — app sẽ tự thử lại.' : net ? 'Không có internet để vào buổi diễn (cần 4G hoặc Wi-Fi có mạng).' : 'Lỗi kết nối: ' + e.type;
    emit('change');
    if (!conn?.open || e.type === 'peer-unavailable') lost(my); // retry with backoff (once connected, the data channel does not need the broker)
  });
}

// Member through the relay: subscribe to our own channel, knock on the show's channel until the Leader's hub joins
// ours and says "open", then the usual hello → welcome → replay → pings.
function connectRelay(opts, rc) {
  closeT();
  const rt = realtime(rc); const code = chanCode(opts.code);
  const name = `br-${code}-${cid}-${rid()}`;
  let opened = false, main = null;
  const my = T = {
    relay: true,
    send: (o) => { if (opened) ch.send(o); },
    close: () => { clearTimeout(my.to); clearInterval(my.knock); ch.leave(); main?.leave(); main = null; },
    lost: () => lost(my),
  };
  const ch = rt.channel(name, {
    onjoin: () => knock(),
    onmsg: (m, rx) => {
      if (T !== my || !m || typeof m !== 'object') return;
      if (m.t === 'open') {
        if (opened) return; opened = true; clearTimeout(my.to); clearInterval(my.knock);
        st.connected = true; st.error = ''; st.path = 'relay'; helloAt = performance.now(); note('open relay');
        ch.send({ t: 'hello', role: 'member', name: opts.name, inst: opts.inst, cid }); gateRelay.last = null; startPings(); emit('change'); return;
      }
      if (m.t === 'bye') { note('bye'); clearTimeout(pingTimer); setTimeout(() => lost(my), Math.random() * 1500); return; } // Leader page closed / reloaded / show ended (every phone reconnects at once → spread over 1.5 s)
      if (m.t === 'welcome') { main?.leave(); main = null; } // the show's channel is only needed to get in
      onMessage(m, rx);
    },
  });
  main = rt.channel('br-' + code, { onjoin: () => knock() });
  const knock = () => { if (!opened && ch.joined && main?.joined) main.send({ t: 'knock', ch: name }); };
  my.knock = setInterval(knock, 2500);
  my.to = setTimeout(() => {
    if (T !== my || opened) return;
    st.error = rt.denied ? 'Máy chủ dự phòng (Supabase) từ chối kết nối: ' + rt.denied + '. Leader kiểm tra Realtime trong dự án Supabase. App tự thử lại.'
      : !rt.up ? 'Không nối được máy chủ dự phòng (Supabase) — kiểm tra internet (4G hoặc Wi-Fi có mạng). App tự thử lại.'
      : 'Chưa thấy Leader — Leader cần mở buổi diễn (và cập nhật app mới nhất). App tự thử lại.';
    emit('change'); lost(my);
  }, 10000);
  emit('change');
}

// Leader (online): this browser is the room. Reload → same room restored from sessionStorage; id still held by the
// broker for a moment → retry instead of giving up. With a relay configured the hub also listens there (after it owns the
// room id, or right away when the PeerJS broker is unreachable — the relay's own claim keeps one hub per show).
function openHub(Peer, roomId, opts, attempt) {
  let room = live.room && live.room.code === opts.code ? live.room : null;
  if (!room) {
    room = new Room((m) => onMessage(m), opts.code);
    room.leaderName = opts.name; room.leaderInst = opts.inst;
    st.epoch = room.epoch; st.lastSeq = room.restored ? 0 : room.seq;
  }
  const rc = relayCfg();
  let rt = null, peer = null;
  const my = T = {
    hub: true,
    send: (o) => { if (o.t === 'cmd') room.leaderCmd(o); else if (o.t === 'status') { room.leaderStatus = o.status; room.presence(); } },
    close: () => { clearTimeout(rt); room.stop(); try { peer?.destroy(); } catch {} },
  };
  live.room = room;
  const up = () => { // the show is reachable (direct and/or relay)
    if (T !== my || st.connected) return;
    st.connected = true; st.role = 'leader'; st.primary = true; st.offset = performance.timeOrigin; st.rtt = 0; st.error = '';
    room.presence(true); emit('change');
    if (room.restored) { room.restored = false; for (const x of room.replay()) onMessage(x); } // resume the show on this page too
  };
  // relay hub state → this page (the latest openHub of this room; a retry after a broker error reuses the room + relay)
  room.onRelay = (s) => {
    if (T !== my) return;
    const was = st.relay; st.relay = s;
    if (s === 'on') { up(); if (/Leader khác|internet/.test(st.error)) st.error = ''; }
    if (s === 'taken' && !st.connected) st.error = 'Đã có một Leader khác đang mở buổi diễn này (máy khác hoặc tab khác).';
    if (was !== s || s === 'taken') emit('change');
  };
  const startRelay = () => {
    if (!rc || T !== my) return;
    if (room.relay) { if (room.relay.active) room.onRelay('on'); return; }
    st.relay = 'wait';
    room.relay = relayHub(room, rc, opts.code, { state: (s) => room.onRelay?.(s) });
  };
  if (!Peer) { startRelay(); emit('change'); return; } // PeerJS library unavailable: relay only
  peer = new Peer(roomId, { debug: 0 });
  peer.on('open', () => {
    if (T !== my) return;
    up(); startRelay();
  });
  peer.on('connection', (conn) => {
    const c = { id: conn.peer.slice(0, 8), lastRx: hubNow(), close: () => { try { conn.close(); } catch {} gone(); },
      send: (o, soft) => {
        try {
          if (!conn.open) return false;
          const q = conn.dataChannel?.bufferedAmount || 0;
          if (q > (2 << 20)) { c.close(); return false; } // phone stopped reading
          if (soft && q > (64 << 10)) return false;
          conn.send(o); return true;
        } catch { return false; }
      } };
    let rx = 0;
    conn.on('open', () => { c.lastRx = hubNow(); room.clients.set(conn.peer, c); stampRx(conn, (t) => { rx = performance.timeOrigin + t; }); });
    conn.on('data', (m) => { const r = rx; rx = 0; room.handle(c, m, r); });
    const gone = () => { if (room.clients.get(conn.peer) === c && room.clients.delete(conn.peer)) room.presence(true); };
    conn.on('close', gone); conn.on('error', gone);
  });
  peer.on('error', (e) => {
    if (T !== my) return;
    if (e.type === 'unavailable-id') {
      // our previous page still registered (reload): the broker frees the id within seconds. Still taken after ~30 s →
      // another Leader has the show open; keep trying slowly so this device takes over when that one leaves.
      st.error = attempt < 15 ? 'Đang mở lại buổi diễn…' : 'Đã có một Leader khác đang mở buổi diễn này (máy khác hoặc tab khác).'; emit('change');
      try { peer.destroy(); } catch {}
      if (room.relay) { room.relay.stop(); room.relay = null; st.relay = null; }
      rt = setTimeout(() => { if (T === my && st.want === opts) openHub(Peer, roomId, opts, attempt + 1); }, attempt < 15 ? 2000 : 5000);
      return;
    }
    const net = ['network', 'server-error', 'socket-error'].includes(e.type);
    if (net && !peer.open) startRelay(); // broker unreachable (blocked network): members can still come in through the relay
    if (!(net && room.relay)) { st.error = net ? 'Không kết nối được internet để mở buổi diễn.' : 'Lỗi kết nối: ' + e.type; emit('change'); }
    if (net && !peer.open) rt = setTimeout(() => { if (T === my && st.want === opts) { try { peer.destroy(); } catch {} openHub(Peer, roomId, opts, attempt + 1); } }, Math.min(8000, 1000 * 2 ** Math.min(attempt, 3)));
  });
  // lost the broker only (members already connected keep their data channels): re-register with backoff
  let bo = 1000;
  peer.on('disconnected', () => { if (T !== my) return; rt = setTimeout(() => { if (T === my && !peer.destroyed && peer.disconnected) { try { peer.reconnect(); } catch {} } }, bo); bo = Math.min(bo * 2, 15000); });
  peer.on('open', () => { bo = 1000; });
}

// recent connection events (diagnostics: live.log in the console / tests)
live.log = [];
function note(e) { live.log.push(Math.round(performance.now()) + ' ' + e); if (live.log.length > 30) live.log.shift(); }
function lost(my) {
  if (my && T !== my) return; // an old transport
  note('lost ' + (T?.relay ? 'relay' : T?.hub ? 'hub' : 'p2p'));
  closeT();
  st.connected = false; if (st.role !== 'leader') st.path = null;
  if (st.role !== 'leader') st.role = null;
  emit('change');
  if (!st.want) return;
  const w = st.want;
  // member, or LAN leader: reconnect with backoff + jitter; state is replayed by the server and deduplicated here
  const d = Math.min(8000, 500 * 2 ** Math.min(tries++, 4)) * (1 + Math.random() * 0.3);
  clearTimeout(retryTimer); retryTimer = setTimeout(() => { if (st.want === w) open(w); }, d);
}

export function disconnect(keepWant = false) {
  if (!keepWant) { st.want = null; st.lastSeq = 0; try { sessionStorage.removeItem(ROOM_KEY); sessionStorage.removeItem(WANT_KEY); } catch {} } // rejoining later replays the show state
  clearTimeout(retryTimer);
  live.room?.stop?.(); closeT(); live.room = null;
  st.connected = false; st.role = null; st.members = []; st.path = null; st.relay = null; preferRelay = false;
  emit('change');
}

// back from the lock screen / another app, or the network came back: reconnect now and re-measure the clock
function wake() {
  RT?.wake();
  if (!st.want || (isHub() && st.connected)) return;
  if (!st.connected || !T) { clearTimeout(retryTimer); tries = 0; open(st.want); return; }
  pingN = 0; clearTimeout(pingTimer); pingTick();
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
if (typeof window !== 'undefined') window.addEventListener('online', wake);

// status: only when it changes (or every 5 s), so presence stays quiet with a full band
export function sendStatus(status) {
  if (!T) return;
  if (T.relay) { if (gateRelay.should(status)) T.send({ t: 'status', status: { ...status, via: 'relay' } }); return; }
  if (gate.should(status)) T.send({ t: 'status', status });
}
export function command(cmd, data = {}) { T?.send({ t: 'cmd', cmd, ...data }); }
export function setSound(on) { st.sound = on; localStorage.setItem('br.live.sound', on ? '1' : '0'); emit('change'); }
export function setManualMs(ms) { st.manualMs = ms; localStorage.setItem('br.live.lat', String(ms)); emit('change'); }

/* ---------------- synced playback + drift correction ---------------- */
let driftTimer = null, gridTimer = null;
export function startSynced(player, cmd) {
  stopDrift();
  player.playAt(ctxTimeForServer(cmd.at), cmd.pos, cmd.countIn || 0);
  // leader = reference: never nudge speed or jump — the backing plays untouched (bit-exact)
  if (player.freeRun) return;
  const track = { player, cmd, err: 0 };
  live.track = track;
  driftTimer = setInterval(() => correct(track), 1000);
}
export function stopDrift() { clearInterval(driftTimer); driftTimer = null; clearInterval(gridTimer); gridTimer = null; live.track = null; }
function correct(track) {
  const p = track.player;
  if (!p.playing || p.disposed) { stopDrift(); return; }
  if (!clockReady()) return; // re-measuring after a reconnect: keep free-running meanwhile
  const ctx = getCtx();
  if (ctx.currentTime < p.startCtx) return;
  const expected = track.cmd.pos + (ctx.currentTime - ctxTimeForServer(track.cmd.at));
  const err = p.currentPos() - expected;
  track.err = err;
  if (Math.abs(err) > 0.035) { p.playAt(ctxTimeForServer(track.cmd.at), track.cmd.pos, 0); return; }
  if (Math.abs(err) > 0.003) p.setRate(1 - Math.max(-0.003, Math.min(0.003, err / 1.5)));
  else if (p.rate !== 1) p.setRate(1);
  emit('drift', err);
}
// member playing only the click (no backing): keep the click grid on the room clock. Timeline time t is heard at room time serverAt.
export function followGrid(mm, serverAt, t) {
  clearInterval(gridTimer); gridTimer = null;
  if (!st.want || st.role === 'leader' || !Number.isFinite(serverAt)) return;
  const track = { grid: true, err: 0 };
  live.track = track;
  gridTimer = setInterval(() => {
    if (!mm.running) { clearInterval(gridTimer); gridTimer = null; if (live.track === track) live.track = null; return; }
    if (!clockReady() || mm.scale !== 1) return;
    const err = mm.ctxOf(t) - ctxTimeForServer(serverAt); // > 0: our clicks come late
    track.err = -err;
    if (Math.abs(err) > 0.05) mm.t0Ctx -= err; // far off (audio was suspended…): re-anchor at once
    else if (Math.abs(err) > 0.002) mm.t0Ctx -= Math.max(-0.01, Math.min(0.01, err)); // ≤ 10 ms per second: inaudible
    emit('drift', -err);
  }, 1000);
}
