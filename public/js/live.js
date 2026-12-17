// BandRoom Live Sync client.
// Two transports, same protocol:
//  - 'online' (default): WebRTC peer-to-peer via PeerJS. The Leader's own browser is the room + clock server (hub).
//    Works from the normal app link (https), over 4G or any Wi-Fi; needs internet only to find each other.
//  - 'lan': WebSocket to the Admin server on the Leader's Mac (no internet needed; open the app from the Mac's address).
// Room clock = wall-anchored monotonic ms (performance.timeOrigin + performance.now() on the server / hub), so scheduled
// times stay valid across reconnects, a server restart or a Leader page reload. Commands carry {epoch, seq}: replays after
// a reconnect are skipped if already run; a new epoch (another room / Leader device) resets the clock.
import { getCtx } from './audio.js';
import { ClockSync, StatusGate, presencePolicy, cmdKey } from './clock.js';

export const live = new EventTarget();
const clock = new ClockSync();
// (exposed for diagnostics / tests)
const gate = new StatusGate();
live.clock = clock;
const st = live.state = {
  connected: false, role: null, id: null, want: null, mode: null, primary: true,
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
  const worst = Math.max(0, ...st.members.filter(m => m.role === 'member').map(m => +m.status?.rtt || 0));
  return Math.max(base, Math.round(worst * 3 + 400));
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
    for (const c of this.clients.values()) { if (t - c.lastRx > 20000) c.close(); else c.send({ t: 'hb' }, true); }
  }
  stop() { clearInterval(this.hb); this.pres.stop(); for (const c of this.clients.values()) c.close(); }
}

/* ---------------- transports ---------------- */
let T = null; // { send(obj), close() } — current transport; callbacks of an old one are ignored
let pingTimer = null, retryTimer = null, pingN = 0, outstanding = null, tries = 0, helloAt = 0;
let peerReady = null;
const loadPeer = () => peerReady ||= new Promise((res, rej) => {
  if (window.Peer) return res(window.Peer);
  const s = document.createElement('script'); s.src = new URL('../vendor/peerjs.min.js', import.meta.url).href;
  s.onload = () => res(window.Peer); s.onerror = () => { peerReady = null; rej(new Error('peerjs')); }; document.head.appendChild(s);
});
/* ---- "is a show open?" for the member's Live page: one quiet peer, a short data connection every few seconds ---- */
let probePeer = null;
export async function probeShow(code) {
  if (!code) return { open: false };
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
export function stopProbe() { try { probePeer?.destroy(); } catch {} probePeer = null; }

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
  if (outstanding != null && t - outstanding > 6000) { T.lost?.(); return; } // no answer for 6 s: the link is dead even if the socket says open
  if (outstanding == null) outstanding = t;
  T.send({ t: 'ping', c0: t });
  pingTimer = setTimeout(pingTick, clock.pingDelay(++pingN));
}
function startPings() { clearTimeout(pingTimer); pingN = 0; outstanding = null; pingTick(); }

// The tab was in a show and got reloaded (crash, update, accidental pull-to-refresh): rejoin the same way.
const WANT_KEY = 'br.live.want';
export function savedSession() {
  try { const v = JSON.parse(sessionStorage.getItem(WANT_KEY)); return v && Date.now() - v.t < 12 * 3600e3 ? v.opts : null; } catch { return null; }
}

/** connect({ role: 'leader'|'member', name, inst, mode: 'online'|'lan', code }) */
export async function connect(opts) {
  disconnect(true);
  try { sessionStorage.setItem(WANT_KEY, JSON.stringify({ opts, t: Date.now() })); } catch {}
  st.want = opts; st.error = ''; st.mode = opts.mode || 'online'; tries = 0;
  emit('change');
  return open(opts);
}
function open(opts) {
  closeT();
  if (st.mode === 'lan') return connectLan(opts);
  return connectOnline(opts);
}
function closeT() { clearTimeout(pingTimer); const t = T; T = null; try { t?.close(); } catch {} if (live.room && t?.hub) live.room = null; }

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
  ws.onopen = () => { opened = true; clearTimeout(my.to); st.connected = true; st.error = ''; helloAt = performance.now(); my.send({ t: 'hello', role: opts.role, name: opts.name, inst: opts.inst, cid }); gate.last = null; startPings(); emit('change'); };
  ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } onMessage(m, ev.timeStamp); };
  ws.onerror = () => { if (!opened) { st.error = 'Không thấy server Live Sync ở ' + location.host + '. Nếu đây là Mac của Leader: tắt Admin (Ctrl+C trong Terminal) rồi chạy lại npm run admin.'; emit('change'); } };
  ws.onclose = () => lost(my);
}

async function connectOnline(opts) {
  if (!opts.code) { st.error = 'Chưa có mã buổi diễn — Leader cần Publish thư viện từ Admin.'; emit('change'); return; }
  let Peer; try { Peer = await loadPeer(); } catch { st.error = 'Không tải được thư viện kết nối'; emit('change'); if (st.want === opts) lost(null); return; }
  if (st.want !== opts) return; // cancelled while loading
  const roomId = roomPeerId(opts.code);
  if (opts.role === 'leader') return openHub(Peer, roomId, opts, 0);
  const peer = new Peer({ debug: 0 });
  let conn = null;
  const my = T = {
    send: (o) => { try { if (conn?.open) conn.send(o); } catch {} },
    close: () => { clearTimeout(my.to); try { peer.destroy(); } catch {} },
    lost: () => lost(my),
  };
  my.to = setTimeout(() => { // broker or ICE never answered
    if (conn?.open) return;
    if (peer.open && conn) st.error = 'Không nối thẳng được tới máy Leader (mạng đang chặn kết nối trực tiếp). Thử cho điện thoại và Leader cùng một Wi-Fi, hoặc đổi qua lại 4G/Wi-Fi — app tự thử lại.';
    else if (!peer.open) st.error = 'Không tới được máy chủ kết nối — kiểm tra internet (4G hoặc Wi-Fi có mạng). App tự thử lại.';
    emit('change'); lost(my);
  }, 15000);
  peer.on('open', () => {
    if (T !== my) return;
    conn = peer.connect(roomId, { reliable: true, serialization: 'json' });
    let rx = 0; const takeRx = () => { const r = rx; rx = 0; return r; };
    conn.on('open', () => { if (T !== my) return; stampRx(conn, (t) => { rx = t; }); clearTimeout(my.to); st.connected = true; st.error = ''; helloAt = performance.now(); my.send({ t: 'hello', role: 'member', name: opts.name, inst: opts.inst, cid }); gate.last = null; startPings(); emit('change'); });
    conn.on('data', (m) => { if (T === my) onMessage(m, takeRx()); });
    conn.on('close', () => lost(my));
    conn.on('error', () => lost(my));
  });
  peer.on('error', (e) => {
    if (T !== my) return;
    st.error = e.type === 'peer-unavailable' ? 'Leader chưa mở buổi diễn. Đợi Leader bấm "Làm Leader" — app sẽ tự thử lại.' : ['network', 'server-error', 'socket-error'].includes(e.type) ? 'Không có internet để vào buổi diễn (cần 4G hoặc Wi-Fi có mạng).' : 'Lỗi kết nối: ' + e.type;
    emit('change');
    if (!conn?.open || e.type === 'peer-unavailable') lost(my); // retry with backoff (once connected, the data channel does not need the broker)
  });
}

// Leader (online): this browser is the room. Reload → same room restored from sessionStorage; id still held by the
// broker for a moment → retry instead of giving up.
function openHub(Peer, roomId, opts, attempt) {
  let room = live.room && live.room.code === opts.code ? live.room : null;
  if (!room) {
    room = new Room((m) => onMessage(m), opts.code);
    room.leaderName = opts.name; room.leaderInst = opts.inst;
    st.epoch = room.epoch; st.lastSeq = room.restored ? 0 : room.seq;
  }
  const peer = new Peer(roomId, { debug: 0 });
  let rt = null;
  const my = T = {
    hub: true,
    send: (o) => { if (o.t === 'cmd') room.leaderCmd(o); else if (o.t === 'status') { room.leaderStatus = o.status; room.presence(); } },
    close: () => { clearTimeout(rt); room.stop(); try { peer.destroy(); } catch {} },
  };
  live.room = room;
  peer.on('open', () => {
    if (T !== my) return;
    st.connected = true; st.role = 'leader'; st.primary = true; st.offset = performance.timeOrigin; st.rtt = 0; st.error = '';
    room.presence(true); emit('change');
    if (room.restored) { room.restored = false; for (const x of room.replay()) onMessage(x); } // resume the show on this page too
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
      rt = setTimeout(() => { if (T === my && st.want === opts) openHub(Peer, roomId, opts, attempt + 1); }, attempt < 15 ? 2000 : 5000);
      return;
    }
    st.error = ['network', 'server-error', 'socket-error'].includes(e.type) ? 'Không kết nối được internet để mở buổi diễn.' : 'Lỗi kết nối: ' + e.type;
    emit('change');
    if (['network', 'server-error', 'socket-error'].includes(e.type) && !peer.open) rt = setTimeout(() => { if (T === my && st.want === opts) { try { peer.destroy(); } catch {} openHub(Peer, roomId, opts, attempt + 1); } }, Math.min(8000, 1000 * 2 ** Math.min(attempt, 3)));
  });
  // lost the broker only (members already connected keep their data channels): re-register with backoff
  let bo = 1000;
  peer.on('disconnected', () => { if (T !== my) return; rt = setTimeout(() => { if (T === my && !peer.destroyed && peer.disconnected) { try { peer.reconnect(); } catch {} } }, bo); bo = Math.min(bo * 2, 15000); });
  peer.on('open', () => { bo = 1000; });
}

function lost(my) {
  if (my && T !== my) return; // an old transport
  closeT();
  st.connected = false;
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
  st.connected = false; st.role = null; st.members = [];
  emit('change');
}

// back from the lock screen / another app, or the network came back: reconnect now and re-measure the clock
function wake() {
  if (!st.want || (isHub() && st.connected)) return;
  if (!st.connected || !T) { clearTimeout(retryTimer); tries = 0; open(st.want); return; }
  pingN = 0; clearTimeout(pingTimer); pingTick();
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
if (typeof window !== 'undefined') window.addEventListener('online', wake);

// status: only when it changes (or every 5 s), so presence stays quiet with a full band
export function sendStatus(status) { if (T && gate.should(status)) T.send({ t: 'status', status }); }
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
