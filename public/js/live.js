// BandRoom Live Sync client: WebSocket to the Leader's Mac, clock sync, scheduled playback, drift correction.
import { getCtx } from './audio.js';

export const live = new EventTarget();
const st = live.state = {
  ws: null, connected: false, role: null, id: null, wantRole: null,
  offset: 0, rtt: null, samples: [], members: [], lastCmd: null, error: '',
  sound: localStorage.getItem('br.live.sound') !== '0',
  manualMs: +localStorage.getItem('br.live.lat') || 0, // extra per-device compensation (ms, + = play earlier)
};
const emit = (type, detail) => live.dispatchEvent(new CustomEvent(type, { detail }));

// Live Sync works when the page is served by the Leader's server (same host has /ws), not from GitHub Pages.
export const liveAvailable = () => !/github\.io$/.test(location.hostname) && location.protocol !== 'file:';
export const isLocalHost = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

export function serverNow() { return performance.now() + st.offset; }

// AudioContext time at which a given server time (ms) is HEARD at the output
export function ctxTimeForServer(serverMs) {
  const ctx = getCtx();
  const localPerf = serverMs - st.offset - st.manualMs;
  let ts = null; try { ts = ctx.getOutputTimestamp && ctx.getOutputTimestamp(); } catch {}
  if (ts && ts.performanceTime > 0 && ts.contextTime > 0) return ts.contextTime + (localPerf - ts.performanceTime) / 1000;
  return ctx.currentTime + (localPerf - performance.now()) / 1000 - (ctx.outputLatency || ctx.baseLatency || 0);
}

let pingTimer = null, retryTimer = null, statusTimer = null;
function sendRaw(obj) { try { if (st.ws && st.ws.readyState === 1) st.ws.send(JSON.stringify(obj)); } catch {} }
function ping() { sendRaw({ t: 'ping', c0: performance.now() }); }

export function connect({ role = 'member', name = '', inst = '', pin = '' } = {}) {
  disconnect(true);
  st.wantRole = role; st.error = '';
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  let ws;
  try { ws = new WebSocket(url); } catch (e) { st.error = 'Không kết nối được: ' + e.message; emit('change'); return; }
  st.ws = ws;
  ws.onopen = () => {
    st.connected = true; st.samples = [];
    sendRaw({ t: 'hello', role, name, inst, pin });
    // burst of pings for a fast initial clock estimate, then every 2 s
    let n = 0; const burst = setInterval(() => { ping(); if (++n >= 12) clearInterval(burst); }, 60);
    clearInterval(pingTimer); pingTimer = setInterval(ping, 2000);
    emit('change');
  };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.t === 'pong') {
      const c1 = performance.now(); const rtt = c1 - m.c0;
      st.samples.push({ rtt, off: m.s - (m.c0 + c1) / 2, at: c1 });
      if (st.samples.length > 30) st.samples.shift();
      // best estimate: offsets of the lowest-RTT third, median
      const best = st.samples.slice().sort((a, b) => a.rtt - b.rtt).slice(0, Math.max(3, Math.ceil(st.samples.length / 3)));
      const offs = best.map(x => x.off).sort((a, b) => a - b);
      st.offset = offs[Math.floor(offs.length / 2)];
      st.rtt = best[0].rtt;
      emit('clock');
      return;
    }
    if (m.t === 'welcome') { st.role = m.role; st.id = m.id; emit('change'); return; }
    if (m.t === 'presence') { st.members = m.list; emit('presence'); return; }
    if (m.t === 'error') { st.error = m.error; emit('change'); return; }
    if (m.t === 'cmd') { st.lastCmd = m; emit('cmd', m); }
  };
  ws.onclose = () => {
    const was = st.connected;
    st.connected = false; st.role = null; clearInterval(pingTimer);
    emit('change');
    if (st.wantRole) { clearTimeout(retryTimer); retryTimer = setTimeout(() => connect({ role: st.wantRole, name, inst, pin }), was ? 1000 : 3000); }
  };
  ws.onerror = () => { st.error = 'Không thấy server Live Sync ở ' + location.host + '. Nếu đây là Mac của Leader: tắt Admin (Ctrl+C trong Terminal) rồi chạy lại npm run admin.'; emit('change'); };
  clearInterval(statusTimer);
}

export function disconnect(keepWant = false) {
  if (!keepWant) st.wantRole = null;
  clearInterval(pingTimer); clearTimeout(retryTimer);
  if (st.ws) { try { st.ws.onclose = null; st.ws.close(); } catch {} }
  st.ws = null; st.connected = false; st.role = null;
  emit('change');
}

export function sendStatus(status) { sendRaw({ t: 'status', status }); }
export function command(cmd, data = {}) { sendRaw({ t: 'cmd', cmd, ...data }); }
export function setSound(on) { st.sound = on; localStorage.setItem('br.live.sound', on ? '1' : '0'); emit('change'); }
export function setManualMs(ms) { st.manualMs = ms; localStorage.setItem('br.live.lat', String(ms)); emit('change'); }
export const isActive = () => !!st.wantRole;

/* ---------- synced playback of a StemPlayer ---------- */
// cmd: {cmd:'play', pos, at(server ms when `pos` is heard), countIn}
export function startSynced(player, cmd) {
  stopDrift();
  const ctxStart = ctxTimeForServer(cmd.at);
  player.playAt(ctxStart, cmd.pos, cmd.countIn || 0);
  const track = { player, cmd, err: 0 };
  live.track = track;
  driftTimer = setInterval(() => correct(track), 1000);
}
let driftTimer = null;
export function stopDrift() { clearInterval(driftTimer); driftTimer = null; live.track = null; }
function correct(track) {
  const p = track.player;
  if (!p.playing || p.disposed) { stopDrift(); return; }
  const ctx = getCtx();
  if (ctx.currentTime < p.startCtx) return; // still counting in
  const expected = track.cmd.pos + (ctx.currentTime - ctxTimeForServer(track.cmd.at));
  const err = p.currentPos() - expected; // + = we are ahead
  track.err = err;
  if (Math.abs(err) > 0.035) { p.playAt(ctxTimeForServer(track.cmd.at), track.cmd.pos, 0); return; } // hard resync
  if (Math.abs(err) > 0.003) p.setRate(1 - Math.max(-0.003, Math.min(0.003, err / 1.5)));
  else if (p.rate !== 1) p.setRate(1);
  emit('drift', err);
}
