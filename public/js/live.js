// BandRoom Live Sync client.
// Two transports, same protocol:
//  - 'online' (default): WebRTC peer-to-peer via PeerJS. The Leader's own browser is the room + clock server.
//    Works from the normal app link (https), over 4G or any Wi-Fi; needs internet only to find each other.
//  - 'lan': WebSocket to the Admin server on the Leader's Mac (no internet needed; open the app from the Mac's address).
import { getCtx } from './audio.js';

export const live = new EventTarget();
const st = live.state = {
  connected: false, role: null, id: null, want: null, mode: null,
  offset: 0, rtt: null, samples: [], members: [], lastCmd: null, error: '',
  sound: localStorage.getItem('br.live.sound') !== '0',
  manualMs: +localStorage.getItem('br.live.lat') || 0,
};
const emit = (type, detail) => live.dispatchEvent(new CustomEvent(type, { detail }));

export const liveAvailable = () => !/github\.io$/.test(location.hostname) && location.protocol !== 'file:'; // LAN server reachable on this origin
export const isLocalHost = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
export const isActive = () => !!st.want;
// true once the clock offset to the Leader is estimated (or when running locally)
export const clockReady = () => !st.want || st.role === 'leader' || st.samples.length >= 4;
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
class Room {
  constructor(deliverLocal) { this.clients = new Map(); this.state = { load: null, transport: null }; this.seq = 0; this.local = deliverLocal; }
  presence() {
    clearTimeout(this._pt);
    this._pt = setTimeout(() => {
      const list = [{ id: 'leader', role: 'leader', name: this.leaderName, inst: this.leaderInst, status: this.leaderStatus || {} },
        ...[...this.clients.values()].filter(c => c.hello).map(c => ({ id: c.id, role: 'member', name: c.name, inst: c.inst, status: c.status || {} }))];
      this.broadcast({ t: 'presence', list });
    }, 150);
  }
  broadcast(msg) { for (const c of this.clients.values()) if (c.hello) c.send(msg); this.local(msg); }
  handle(c, m) {
    if (m.t === 'ping') return c.send({ t: 'pong', c0: m.c0, s: performance.now() });
    if (m.t === 'hello') {
      Object.assign(c, { hello: true, name: String(m.name || '').slice(0, 40) || 'Thành viên', inst: String(m.inst || '').slice(0, 20) });
      c.send({ t: 'welcome', id: c.id, role: 'member', s: performance.now() });
      if (this.state.load) c.send(this.state.load);
      if (this.state.transport) c.send(this.state.transport);
      this.presence(); return;
    }
    if (m.t === 'status') { c.status = m.status || {}; this.presence(); }
  }
  leaderCmd(m) {
    const out = { ...m, t: 'cmd', seq: ++this.seq, s: performance.now() };
    if (m.cmd === 'load') { this.state.load = out; this.state.transport = null; }
    if (m.cmd === 'play' || m.cmd === 'stop') this.state.transport = out;
    if (m.cmd === 'cue') { this.state.load = { ...out, cmd: 'load' }; this.state.transport = out; }
    this.broadcast(out);
  }
}

/* ---------------- transports ---------------- */
let T = null; // { send(obj), close() }
let pingTimer = null, retryTimer = null;
let peerReady = null;
const loadPeer = () => peerReady ||= new Promise((res, rej) => {
  if (window.Peer) return res(window.Peer);
  const s = document.createElement('script'); s.src = new URL('../vendor/peerjs.min.js', import.meta.url).href;
  s.onload = () => res(window.Peer); s.onerror = () => { peerReady = null; rej(new Error('peerjs')); }; document.head.appendChild(s);
});
export const roomPeerId = (code) => 'bandroom-' + String(code).toLowerCase().replace(/[^a-z0-9]/g, '');

function onMessage(m) {
  if (m.t === 'pong') {
    const c1 = performance.now(); const rtt = c1 - m.c0;
    st.samples.push({ rtt, off: m.s - (m.c0 + c1) / 2 });
    if (st.samples.length > 30) st.samples.shift();
    const best = st.samples.slice().sort((a, b) => a.rtt - b.rtt).slice(0, Math.max(3, Math.ceil(st.samples.length / 3)));
    const offs = best.map(x => x.off).sort((a, b) => a - b);
    st.offset = offs[Math.floor(offs.length / 2)]; st.rtt = best[0].rtt;
    emit('clock'); return;
  }
  if (m.t === 'welcome') { st.role = m.role; st.id = m.id; emit('change'); return; }
  if (m.t === 'presence') { st.members = m.list; emit('presence'); return; }
  if (m.t === 'error') { st.error = m.error; emit('change'); return; }
  if (m.t === 'cmd') { st.lastCmd = m; emit('cmd', m); }
}
function startPings() {
  st.samples = [];
  let n = 0; const burst = setInterval(() => { T?.send({ t: 'ping', c0: performance.now() }); if (++n >= 12) clearInterval(burst); }, 60);
  clearInterval(pingTimer); pingTimer = setInterval(() => T?.send({ t: 'ping', c0: performance.now() }), 2000);
}

/** connect({ role: 'leader'|'member', name, inst, mode: 'online'|'lan', code }) */
export async function connect(opts) {
  disconnect(true);
  st.want = opts; st.error = ''; st.mode = opts.mode || 'online';
  emit('change');
  if (st.mode === 'lan') return connectLan(opts);
  return connectOnline(opts);
}

function connectLan(opts) {
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  let ws; try { ws = new WebSocket(url); } catch (e) { st.error = e.message; emit('change'); return; }
  T = { send: (o) => { try { if (ws.readyState === 1) ws.send(JSON.stringify(o)); } catch {} }, close: () => { ws.onclose = null; try { ws.close(); } catch {} } };
  ws.onopen = () => { st.connected = true; T.send({ t: 'hello', role: opts.role, name: opts.name, inst: opts.inst }); startPings(); emit('change'); };
  ws.onmessage = (ev) => { try { onMessage(JSON.parse(ev.data)); } catch {} };
  ws.onerror = () => { st.error = 'Không thấy server Live Sync ở ' + location.host + '. Nếu đây là Mac của Leader: tắt Admin (Ctrl+C trong Terminal) rồi chạy lại npm run admin.'; emit('change'); };
  ws.onclose = () => lost();
}

async function connectOnline(opts) {
  if (!opts.code) { st.error = 'Chưa có mã buổi diễn — Leader cần Publish thư viện từ Admin.'; emit('change'); return; }
  let Peer; try { Peer = await loadPeer(); } catch { st.error = 'Không tải được thư viện kết nối'; emit('change'); return; }
  const roomId = roomPeerId(opts.code);
  if (opts.role === 'leader') {
    const peer = new Peer(roomId, { debug: 0 });
    const room = new Room((m) => onMessage(m));
    room.leaderName = opts.name; room.leaderInst = opts.inst;
    T = {
      send: (o) => { if (o.t === 'cmd') room.leaderCmd(o); else if (o.t === 'status') { room.leaderStatus = o.status; room.presence(); } },
      close: () => { try { peer.destroy(); } catch {} },
    };
    peer.on('open', () => { st.connected = true; st.role = 'leader'; st.offset = 0; st.rtt = 0; room.presence(); emit('change'); });
    peer.on('connection', (conn) => {
      const c = { id: conn.peer.slice(0, 8), send: (o) => { try { if (conn.open) conn.send(o); } catch {} } };
      conn.on('open', () => room.clients.set(conn.peer, c));
      conn.on('data', (m) => room.handle(c, m));
      const gone = () => { if (room.clients.delete(conn.peer)) room.presence(); };
      conn.on('close', gone); conn.on('error', gone);
    });
    peer.on('error', (e) => {
      st.error = e.type === 'unavailable-id' ? 'Đã có một Leader khác đang mở buổi diễn này (máy khác hoặc tab khác).' : ['network', 'server-error', 'socket-error'].includes(e.type) ? 'Không kết nối được internet để mở buổi diễn.' : 'Lỗi kết nối: ' + e.type;
      emit('change');
    });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch {} });
    live.room = room;
    return;
  }
  const peer = new Peer({ debug: 0 });
  let conn = null;
  T = { send: (o) => { try { if (conn?.open) conn.send(o); } catch {} }, close: () => { try { peer.destroy(); } catch {} } };
  peer.on('open', () => {
    conn = peer.connect(roomId, { reliable: true, serialization: 'json' });
    conn.on('open', () => { st.connected = true; st.error = ''; T.send({ t: 'hello', role: 'member', name: opts.name, inst: opts.inst }); startPings(); emit('change'); });
    conn.on('data', onMessage);
    conn.on('close', lost);
    conn.on('error', lost);
  });
  peer.on('error', (e) => {
    st.error = e.type === 'peer-unavailable' ? 'Leader chưa mở buổi diễn. Đợi Leader bấm "Làm Leader" — app sẽ tự thử lại.' : ['network', 'server-error', 'socket-error'].includes(e.type) ? 'Không có internet để vào buổi diễn (cần 4G hoặc Wi-Fi có mạng).' : 'Lỗi kết nối: ' + e.type;
    emit('change');
    if (e.type === 'peer-unavailable') lost();
  });
}

function lost() {
  const was = st.connected;
  st.connected = false; clearInterval(pingTimer);
  if (st.role !== 'leader') st.role = null;
  emit('change');
  if (st.want && st.want.role !== 'leader') { clearTimeout(retryTimer); const w = st.want; retryTimer = setTimeout(() => { if (st.want === w) connect(w); }, was ? 1000 : 4000); }
}

export function disconnect(keepWant = false) {
  if (!keepWant) st.want = null;
  clearInterval(pingTimer); clearTimeout(retryTimer);
  try { T?.close(); } catch {}
  T = null; live.room = null;
  st.connected = false; st.role = null; st.members = [];
  emit('change');
}

export function sendStatus(status) { T?.send({ t: 'status', status }); }
export function command(cmd, data = {}) { T?.send({ t: 'cmd', cmd, ...data }); }
export function setSound(on) { st.sound = on; localStorage.setItem('br.live.sound', on ? '1' : '0'); emit('change'); }
export function setManualMs(ms) { st.manualMs = ms; localStorage.setItem('br.live.lat', String(ms)); emit('change'); }

/* ---------------- synced playback + drift correction ---------------- */
let driftTimer = null;
export function startSynced(player, cmd) {
  stopDrift();
  player.playAt(ctxTimeForServer(cmd.at), cmd.pos, cmd.countIn || 0);
  // leader = reference: never nudge speed or jump — the backing plays untouched (bit-exact)
  if (player.freeRun) return;
  const track = { player, cmd, err: 0 };
  live.track = track;
  driftTimer = setInterval(() => correct(track), 1000);
}
export function stopDrift() { clearInterval(driftTimer); driftTimer = null; live.track = null; }
function correct(track) {
  const p = track.player;
  if (!p.playing || p.disposed) { stopDrift(); return; }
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
