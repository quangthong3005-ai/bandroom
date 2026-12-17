#!/usr/bin/env node
// BandRoom Live Sync — load / latency / robustness harness for the LAN WebSocket server (admin/live-server.mjs).
//
//   node tools/live-loadtest.mjs [--port 8793] [--members 9] [--leaders 1] [--secs 20] [--jitter] [--client old|new] [--json out.json]
//
// Starts its own admin server (BR_CHILD=1 PORT=…) unless --external is given, then:
//   1. connects 1–2 leaders + N members (raw WebSocket clients that behave like the app: hello, ping cadence, status every 1.5 s)
//   2. measures clock-sync offset error (vs. a min-RTT probe), command fan-out latency leader→members (p50/p95/max),
//      presence/status traffic (msgs/s, bytes/s per client), server CPU
//   3. late join (replay), abrupt drop + reconnect, half-open dead socket, slow (non-reading) socket, two-leader conflict
//   4. RFC 6455 framing: fragmentation, ping/pong/close opcodes, >64 KB payload, partial TCP chunks, unmasked frames, oversize
// --jitter adds simulated Wi-Fi delay (order-preserving, asymmetric, 5 % spikes) to the member links.
// --client new uses the app's shared clock estimator / status gate (public/js/clock.js); 'old' = the original algorithm.
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => { if (x.startsWith('--')) a.push([x.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]); return a; }, []));
const PORT = +args.port || 8793;
const NMEM = +args.members || 9;
const NLEAD = +args.leaders || 1;
const SECS = +args.secs || 20;
const JITTER = !!args.jitter;
const CLIENT = args.client || (fs.existsSync(path.join(ROOT, 'public/js/clock.js')) ? 'new' : 'old');
const URL_WS = `ws://127.0.0.1:${PORT}/ws`;
const wall = () => performance.timeOrigin + performance.now(); // same clock base for every client in this process
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const pct = (arr, p) => { if (!arr.length) return null; const s = arr.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; };
const r2 = (x) => x == null ? null : Math.round(x * 100) / 100;
const stats = (arr) => ({ n: arr.length, p50: r2(pct(arr, 50)), p95: r2(pct(arr, 95)), max: r2(arr.length ? Math.max(...arr) : null) });

let shared = null;
if (CLIENT === 'new') shared = await import(path.join(ROOT, 'public/js/clock.js'));

// ---------- old client estimator (copied from the original live.js) ----------
class OldClock {
  constructor() { this.samples = []; this.offset = 0; this.rtt = null; }
  add(c0, s, c1) {
    const rtt = c1 - c0; this.samples.push({ rtt, off: s - (c0 + c1) / 2 });
    if (this.samples.length > 30) this.samples.shift();
    const best = this.samples.slice().sort((a, b) => a.rtt - b.rtt).slice(0, Math.max(3, Math.ceil(this.samples.length / 3)));
    const offs = best.map(x => x.off).sort((a, b) => a - b);
    this.offset = offs[Math.floor(offs.length / 2)]; this.rtt = best[0].rtt;
  }
  get ready() { return this.samples.length >= 4; }
  pingDelay(n) { return n < 12 ? 60 : 2000; }
}

// ---------- simulated link (order-preserving delay) ----------
function linkDelay(on) {
  if (!on) return 0;
  let d = 3 + -Math.log(1 - Math.random()) * 6; // base + exponential
  if (Math.random() < 0.05) d += 80 + Math.random() * 220; // Wi-Fi retry / power-save spike
  return d;
}
class Pipe { // FIFO with per-message delay, preserves order (TCP)
  constructor(fn, jitter) { this.fn = fn; this.last = 0; this.jitter = jitter; this.q = []; this.t = null; }
  push(x) {
    if (!this.jitter) return this.fn(x);
    const at = Math.max(this.last, performance.now() + linkDelay(true)); this.last = at; this.q.push({ at, x }); this.arm();
  }
  arm() { if (this.t || !this.q.length) return; this.t = setTimeout(() => { this.t = null; const now = performance.now(); while (this.q.length && this.q[0].at <= now + 0.5) this.fn(this.q.shift().x); this.arm(); }, Math.max(0, this.q[0].at - performance.now())); }
}

// ---------- app-like client ----------
let clientNo = 0;
class Client {
  constructor({ role = 'member', name, jitter = JITTER, statusEvery = 1500 } = {}) {
    this.role = role; this.name = name || `${role}${++clientNo}`; this.jitter = jitter;
    this.clock = CLIENT === 'new' ? new shared.ClockSync() : new OldClock();
    this.recv = []; this.counts = {}; this.bytes = 0; this.msgs = 0; this.cmds = []; this.statusEvery = statusEvery;
    this.gate = CLIENT === 'new' ? new shared.StatusGate() : null; this.lastSeq = 0; this.epoch = null; this.skew = 0;
  }
  connect() {
    return new Promise((res, rej) => {
      const ws = this.ws = new WebSocket(URL_WS);
      this.out = new Pipe((s) => { try { if (ws.readyState === 1) ws.send(s); } catch {} }, this.jitter);
      this.in = new Pipe((d) => this.onMsg(d), this.jitter);
      ws.onopen = () => {
        this.helloAt = wall();
        this.send({ t: 'hello', role: this.role, name: this.name, inst: 'gtr' });
        this.pingN = 0; const tick = () => { if (this.closed) return; this.send({ t: 'ping', c0: this.now() }); this.pingT = setTimeout(tick, this.clock.pingDelay(++this.pingN)); }; tick();
        this.statusT = setInterval(() => this.status(), this.statusEvery);
        res(this);
      };
      ws.onerror = (e) => rej(e);
      ws.onmessage = (ev) => { const now = wall(); this.in.push({ data: ev.data, wire: now }); };
      ws.onclose = () => { this.closed = true; clearTimeout(this.pingT); clearInterval(this.statusT); };
    });
  }
  send(o) { this.out.push(JSON.stringify(o)); }
  now() { return performance.now() + this.skewNow(); }
  skewNow() { return this.skew + (this.ppm ? (performance.now() - this.ppmT0) * this.ppm * 1e-6 : 0); } // + a crystal running fast/slow // this device's local clock (skew simulates a suspended/stepped clock)
  status() {
    const st = { song: this.song || null, ready: true, err: Math.round(Math.random() * 4 - 2), rtt: this.clock.rtt != null ? Math.round(this.clock.rtt) : null, sound: true, lat: 0 };
    if (this.gate && !this.gate.should(st)) return;
    this.send({ t: 'status', status: st });
  }
  onMsg({ data, wire }) {
    const now = wall(); this.msgs++; this.bytes += data.length;
    let m; try { m = JSON.parse(data); } catch { return; }
    this.counts[m.t] = (this.counts[m.t] || 0) + 1;
    if (m.t === 'pong') { this.clock.add(m.c0, m.s, this.now()); return; }
    if (m.t === 'welcome') { this.id = m.id; this.gotRole = m.role; if (m.epoch && m.epoch !== this.epoch) { this.epoch = m.epoch; this.lastSeq = 0; } this.welcomeAt = now; if (this.clock.seed) this.clock.seed(m.s, this.helloAt - performance.timeOrigin + this.skew, this.now()); return; }
    if (m.t === 'presence') { this.presence = m.list; return; }
    if (m.t === 'cmd') {
      const dup = m.seq != null && m.seq <= this.lastSeq && m.epoch === this.epoch;
      if (m.seq != null && !dup) this.lastSeq = m.seq;
      this.cmds.push({ ...m, _rx: now, _wire: wire, _dup: dup });
      if (m.cmd === 'load' || m.cmd === 'play') this.song = m.songId;
    }
  }
  close() { this.closed = true; clearTimeout(this.pingT); clearInterval(this.statusT); try { this.ws.close(); } catch {} }
}

// ---------- raw RFC 6455 client for framing tests ----------
function rawFrame(op, payload, { mask = true, fin = true } = {}) {
  payload = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const n = payload.length; let head;
  if (n < 126) { head = Buffer.alloc(2); head[1] = n; } else if (n < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(n, 2); } else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  head[0] = (fin ? 0x80 : 0) | op; if (mask) head[1] |= 0x80;
  if (!mask) return Buffer.concat([head, payload]);
  const key = crypto.randomBytes(4); const p = Buffer.from(payload); for (let i = 0; i < p.length; i++) p[i] ^= key[i & 3];
  return Buffer.concat([head, key, p]);
}
function rawConnect({ read = true } = {}) {
  return new Promise((res, rej) => {
    const sock = net.connect(PORT, '127.0.0.1');
    const r = { sock, frames: [], closed: false, buf: Buffer.alloc(0) };
    sock.on('connect', () => sock.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    let hs = false;
    sock.on('data', (d) => {
      r.buf = Buffer.concat([r.buf, d]);
      if (!hs) { const i = r.buf.indexOf('\r\n\r\n'); if (i < 0) return; hs = true; r.buf = r.buf.subarray(i + 4); res(r); if (!read) sock.pause(); }
      while (r.buf.length >= 2) {
        let len = r.buf[1] & 0x7f, off = 2;
        if (len === 126) { if (r.buf.length < 4) return; len = r.buf.readUInt16BE(2); off = 4; } else if (len === 127) { if (r.buf.length < 10) return; len = Number(r.buf.readBigUInt64BE(2)); off = 10; }
        if (r.buf.length < off + len) return;
        r.frames.push({ op: r.buf[0] & 0x0f, fin: !!(r.buf[0] & 0x80), payload: r.buf.subarray(off, off + len) });
        r.buf = r.buf.subarray(off + len);
      }
    });
    sock.on('close', () => { r.closed = true; }); sock.on('error', () => { r.closed = true; });
    setTimeout(() => rej(new Error('handshake timeout')), 3000);
  });
}
const texts = (r) => r.frames.filter(f => f.op === 1).map(f => { try { return JSON.parse(f.payload.toString()); } catch { return null; } });
async function waitFor(fn, ms = 2000, step = 10) { const t0 = performance.now(); while (performance.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(step); } return fn(); }

// ---------- server process ----------
let srv = null, srvPid = null;
async function startServer() {
  if (args.external) { srvPid = +args.pid || null; return; }
  srv = spawn(process.execPath, ['admin/server.mjs'], { cwd: ROOT, env: { ...process.env, BR_CHILD: '1', PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  srvPid = srv.pid; let out = '';
  srv.stdout.on('data', d => { out += d; }); srv.stderr.on('data', d => { out += d; if (args.verbose) process.stderr.write(d); });
  for (let i = 0; i < 100 && !/BandRoom Admin/.test(out); i++) await sleep(50);
  if (!/BandRoom Admin/.test(out)) throw new Error('server did not start: ' + out);
}
const cpuTicks = () => { try { const f = fs.readFileSync(`/proc/${srvPid}/stat`, 'utf8').split(') ')[1].split(' '); return +f[11] + +f[12]; } catch { return null; } };
const rssMB = () => { try { return Math.round(+/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${srvPid}/status`, 'utf8'))[1] / 1024); } catch { return null; } };
const alive = () => { try { process.kill(srvPid, 0); return true; } catch { return false; } };

// ---------- main ----------
const R = { client: CLIENT, jitter: JITTER, members: NMEM, leaders: NLEAD, secs: SECS };
await startServer();
try {
  // truth for the clock offset: probe with many back-to-back pings on loopback, min RTT
  const probe = new Client({ role: 'member', name: 'probe', jitter: false, statusEvery: 1e9 });
  await probe.connect();
  const probeSamples = [];
  for (let i = 0; i < 80; i++) { const c0 = performance.now(); probe.send({ t: 'ping', c0 }); await waitFor(() => probe.counts.pong > i, 500, 1); }
  // probe.clock is fine but take the min-RTT sample explicitly
  const truth = (() => { const best = probe.clock.samples.slice().sort((a, b) => a.rtt - b.rtt)[0]; return { off: best.off, rtt: best.rtt }; })();
  probe.close();

  const leaders = []; for (let i = 0; i < NLEAD; i++) leaders.push(await new Client({ role: 'leader', name: 'Leader' + (i || ''), jitter: false }).connect());
  const members = []; for (let i = 0; i < NMEM; i++) members.push(new Client({ role: 'member', name: 'M' + (i + 1) }));
  if (members[2]) { members[2].ppm = 100; members[2].ppmT0 = performance.now(); } // M3's clock runs 100 ppm fast (cheap phone crystal)
  await Promise.all(members.map(m => m.connect()));
  const all = () => [...leaders, ...members];
  const errNow = (c) => Math.abs(c.clock.offset - (truth.off - c.skewNow()));
  const conv = {};
  for (const t of [300, 1000, 3000]) { await sleep(t - (conv.last || 0)); conv.last = t; conv['errMs@' + t] = stats(members.filter(m => m.clock.ready).map(errNow)); conv['ready@' + t] = members.filter(m => m.clock.ready).length; }
  delete conv.last; R.convergence = conv; console.log('convergence', JSON.stringify(conv));

  // --- steady state: measure traffic + clock + fan-out
  const t0 = performance.now(); const c0 = cpuTicks(); const snap0 = all().map(c => ({ msgs: c.msgs, bytes: c.bytes, pres: c.counts.presence || 0 }));
  const lat = []; const latRaw = [];
  const L0 = leaders[0];
  let k = 0;
  const end = performance.now() + SECS * 1000;
  while (performance.now() < end) {
    const kind = ['load', 'play', 'stop', 'cue'][k % 4];
    const sent = wall();
    const at = L0.clock.offset + performance.now() + 1500;
    L0.send({ t: 'cmd', cmd: kind, songId: 'this-love', pos: 0, at, probe: k, sent });
    await sleep(500 + Math.random() * 300);
    for (const m of members) { const c = m.cmds.find(x => x.probe === k); if (c) { lat.push(c._rx - sent); latRaw.push(c._wire - sent); } }
    k++;
  }
  const secs = (performance.now() - t0) / 1000; const c1 = cpuTicks();
  const per = all().map((c, i) => ({ name: c.name, msgsPerSec: (c.msgs - snap0[i].msgs) / secs, bytesPerSec: (c.bytes - snap0[i].bytes) / secs, presencePerSec: ((c.counts.presence || 0) - snap0[i].pres) / secs }));
  const totalMsgs = per.reduce((a, x) => a + x.msgsPerSec, 0);
  const offErr = members.map(m => m.clock.offset - (truth.off - m.skewNow()));
  const missed = members.reduce((a, m) => a + (k - m.cmds.filter(x => x.probe != null && !x._dup).length), 0);
  R.steady = {
    secs: r2(secs), cmds: k, missedCmdDeliveries: missed,
    fanoutMs_wire: stats(latRaw), fanoutMs_withJitter: stats(lat),
    clockOffsetErrMs: { ...stats(offErr.map(Math.abs)), signed: offErr.map(r2) }, clockErr100ppmMember: r2(offErr[2]), truthRtt: r2(truth.rtt),
    serverOutMsgsPerSec: r2(totalMsgs), perClientMsgsPerSec: r2(totalMsgs / per.length), presencePerClientPerSec: r2(per.reduce((a, x) => a + x.presencePerSec, 0) / per.length),
    perClientBytesPerSec: Math.round(per.reduce((a, x) => a + x.bytesPerSec, 0) / per.length),
    serverCpuPct: c0 != null && c1 != null ? r2((c1 - c0) / 100 / secs * 100) : null, serverRssMB: rssMB(),
  };
  console.log('steady', JSON.stringify(R.steady));

  // --- clock step: member 2's local clock jumps by -80 ms (phone suspended / perf clock paused). How long until it re-converges?
  { const m = members[1]; m.skew = -80; const ts = performance.now();
    const ok = await waitFor(() => errNow(m) < 2, 40000, 50);
    R.clockStep = { stepMs: -80, reconvergedAfterMs: ok ? Math.round(performance.now() - ts) : null, errNowMs: r2(errNow(m)) }; console.log('clockStep', JSON.stringify(R.clockStep)); }

  // --- late join mid-song
  L0.send({ t: 'cmd', cmd: 'load', songId: 'purple-rain', sl: '31-12', i: 1 });
  await sleep(100);
  L0.send({ t: 'cmd', cmd: 'play', songId: 'purple-rain', pos: 0, at: L0.clock.offset + performance.now() + 1500, countIn: 0 });
  await sleep(2500);
  const late = new Client({ name: 'Late', jitter: false }); await late.connect();
  await waitFor(() => late.cmds.length >= 2, 2000);
  R.lateJoin = { replayed: late.cmds.map(c => c.cmd + ':' + c.songId), msToReplay: late.cmds.length ? r2(late.cmds[late.cmds.length - 1]._rx - late.helloAt) : null };
  console.log('lateJoin', JSON.stringify(R.lateJoin));

  // --- graceful leave + rejoin of a member (same name): no duplicate in presence, replay again
  late.close(); await sleep(1200);
  const pres = () => (L0.presence || []).filter(x => x.role === 'member').length;
  R.presenceAfterLeave = pres();

  // --- abrupt drop: a raw client that says hello and then its TCP dies without a close frame (destroy)
  const ab = await rawConnect(); ab.sock.write(rawFrame(1, JSON.stringify({ t: 'hello', role: 'member', name: 'Abrupt' }))); await waitFor(() => (L0.presence || []).some(x => x.name === 'Abrupt'), 3000);
  const before = pres(); ab.sock.destroy(); await sleep(1500);
  R.abruptDrop = { presenceBefore: before, presenceAfter: pres() }; console.log('abruptDrop', JSON.stringify(R.abruptDrop));

  // --- half-open / dead socket: hello then silence (no reads, no pings, no close). Server should drop it after a heartbeat timeout.
  const dead = await rawConnect({ read: false }); dead.sock.write(rawFrame(1, JSON.stringify({ t: 'hello', role: 'member', name: 'Ghost' })));
  const has = (n) => (L0.presence || []).some(x => x.name === n);
  await waitFor(() => has('Ghost'), 3000); const withGhost = pres();
  const tg = performance.now(); const gone = await waitFor(() => !has('Ghost'), +args.ghostWait || 30000, 200);
  R.deadSocket = { presenceWithGhost: withGhost, droppedAfterMs: gone ? Math.round(performance.now() - tg) : null };
  console.log('deadSocket', JSON.stringify(R.deadSocket));
  try { dead.sock.destroy(); } catch {}

  // --- slow (non-reading) socket flooded by broadcasts: server memory must stay bounded, others unaffected
  const slow = await rawConnect({ read: false }); slow.sock.write(rawFrame(1, JSON.stringify({ t: 'hello', role: 'member', name: 'Slow' })));
  const rss0 = rssMB(); const big = 'x'.repeat(30000); const tf = performance.now(); const latF = [];
  for (let i = 0; i < 400; i++) { const sent = wall(); L0.send({ t: 'cmd', cmd: 'note', pad: big, probe: 'f' + i, sent }); if (i % 50 === 0) await sleep(20); }
  await sleep(1500);
  const slowGone = await waitFor(() => !has('Slow'), 2500, 100);
  for (const m of members) for (const c of m.cmds) if (String(c.probe).startsWith('f')) latF.push(c._wire - c.sent);
  R.slowSocket = { rssBeforeMB: rss0, rssAfterMB: rssMB(), floodMs: Math.round(performance.now() - tf), othersGot: latF.length, expected: 400 * members.length, fanoutDuringFlood: stats(latF), slowDroppedByServer: !!slowGone };
  console.log('slowSocket', JSON.stringify(R.slowSocket));
  try { slow.sock.destroy(); } catch {}

  // --- reconnect after drop (member closes and reconnects): replay + dedupe by seq
  const m0 = members[0]; const nBefore = m0.cmds.length; const epoch = m0.epoch, lastSeq = m0.lastSeq;
  m0.ws.close(); await sleep(300);
  const m0b = new Client({ name: m0.name, jitter: false }); m0b.epoch = epoch; m0b.lastSeq = lastSeq; await m0b.connect();
  await sleep(800);
  R.reconnect = { replayed: m0b.cmds.map(c => c.cmd), duplicatesSkippable: m0b.cmds.filter(c => c._dup).length, serverSendsEpoch: !!m0b.epoch };
  members[0] = m0b; console.log('reconnect', JSON.stringify(R.reconnect));

  // --- two leaders: both press play for the same chained next song at the same instant (duplicate) + a real conflict
  const L1 = leaders[1] || await new Client({ role: 'leader', name: 'Leader2', jitter: false }).connect();
  await sleep(500);
  const at2 = L0.clock.offset + performance.now() + 3000; const n2 = members.map(m => m.cmds.length);
  L0.send({ t: 'cmd', cmd: 'play', songId: 'let-it-be', pos: 0, at: at2, chain: true });
  L1.send({ t: 'cmd', cmd: 'play', songId: 'let-it-be', pos: 0, at: at2, chain: true });
  await sleep(600);
  const got2 = members.map((m, i) => m.cmds.slice(n2[i]).filter(c => c.cmd === 'play' && !c._dup).length);
  // conflict: different commands → every member must see them in the same order
  L0.send({ t: 'cmd', cmd: 'stop', songId: 'let-it-be', tag: 'A' }); L1.send({ t: 'cmd', cmd: 'load', songId: 'this-love', tag: 'B' });
  await sleep(600);
  const orders = new Set(members.map(m => m.cmds.filter(c => c.tag).map(c => c.tag).join('')));
  R.twoLeaders = { playsPerMemberForDuplicate: [...new Set(got2)], consistentOrder: orders.size === 1, order: [...orders], secondLeaderRole: L1.gotRole, primaryFlags: [L0, L1].map(l => (l.presence || []).find(x => x.id === l.id)?.primary ?? null) };
  console.log('twoLeaders', JSON.stringify(R.twoLeaders));

  // --- framing robustness
  const F = {};
  { const r = await rawConnect(); const msg = JSON.stringify({ t: 'hello', role: 'member', name: 'Frag' }); const a = msg.slice(0, 10), b = msg.slice(10, 20), c = msg.slice(20);
    r.sock.write(rawFrame(1, a, { fin: false })); r.sock.write(rawFrame(9, 'hb')); r.sock.write(rawFrame(0, b, { fin: false })); r.sock.write(rawFrame(0, c, { fin: true }));
    F.fragmented = !!(await waitFor(() => texts(r).find(m => m?.t === 'welcome'), 1500)); F.pingInsideFragmentAnsweredWithPong = r.frames.some(f => f.op === 0xA && f.payload.toString() === 'hb'); r.sock.destroy(); }
  { const r = await rawConnect(); const msg = rawFrame(1, JSON.stringify({ t: 'ping', c0: 42 })); for (const b of msg) { r.sock.write(Buffer.from([b])); await sleep(2); }
    F.byteByByte = !!(await waitFor(() => texts(r).find(m => m?.t === 'pong' && m.c0 === 42), 1500)); r.sock.destroy(); }
  { const r = await rawConnect(); r.sock.write(rawFrame(1, JSON.stringify({ t: 'ping', c0: 7, pad: 'y'.repeat(70000) })));
    F.payload70KB = !!(await waitFor(() => texts(r).find(m => m?.t === 'pong' && m.c0 === 7), 1500)); r.sock.destroy(); }
  { const r = await rawConnect(); r.sock.write(rawFrame(9, 'abc')); F.pingOpcode = !!(await waitFor(() => r.frames.find(f => f.op === 0xA && f.payload.toString() === 'abc'), 1000)); r.sock.destroy(); }
  { const r = await rawConnect(); const p = Buffer.alloc(2); p.writeUInt16BE(1000); r.sock.write(rawFrame(8, p)); await waitFor(() => r.closed, 1500); F.closeEchoed = r.frames.some(f => f.op === 8); F.closeEnded = r.closed; }
  { const r = await rawConnect(); r.sock.write(rawFrame(1, JSON.stringify({ t: 'ping', c0: 1 }), { mask: false })); await sleep(400); F.unmaskedRejected = r.closed || !texts(r).some(m => m?.t === 'pong'); r.sock.destroy(); }
  { const r = await rawConnect(); const head = Buffer.alloc(14); head[0] = 0x81; head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(5 << 20), 2); r.sock.write(head); await waitFor(() => r.closed, 1500); F.oversizeClosed = r.closed; }
  { const r = await rawConnect(); r.sock.write(Buffer.concat([rawFrame(1, JSON.stringify({ t: 'ping', c0: 1 })), rawFrame(1, JSON.stringify({ t: 'ping', c0: 2 })), rawFrame(1, JSON.stringify({ t: 'ping', c0: 3 }))]));
    F.coalescedFrames = (await waitFor(() => texts(r).filter(m => m?.t === 'pong').length === 3, 1000)) === true; r.sock.destroy(); }
  { const r = await rawConnect(); r.sock.write(rawFrame(1, '{not json')); r.sock.write(rawFrame(2, Buffer.from([1, 2, 3]))); r.sock.write(rawFrame(1, JSON.stringify({ t: 'ping', c0: 5 })));
    F.garbageTolerated = !!(await waitFor(() => texts(r).find(m => m?.t === 'pong' && m.c0 === 5), 1000)); r.sock.destroy(); }
  F.serverAlive = alive();
  R.framing = F; console.log('framing', JSON.stringify(F));

  for (const c of [...all(), L1]) c.close();
} finally {
  if (srv) srv.kill();
}
if (args.json) fs.writeFileSync(args.json, JSON.stringify(R, null, 2));
console.log('\nRESULT', JSON.stringify(R, null, 2));
process.exit(0);
