// BandRoom Live Sync — WebSocket server (RFC 6455, no dependencies) attached to the admin HTTP server.
// Roles: one or more "leader" clients (only from this Mac, or with LEADER_PIN) send commands; "member" clients follow.
// With several leaders (e.g. a second tab) the first one is "primary": only it chains the setlist; when it leaves the next takes over.
// Clock: wall-anchored monotonic ms (performance.timeOrigin + performance.now()), so scheduled times survive a server restart
// or a Leader page reload. Clients send {t:'ping', c0}, server answers {t:'pong', c0, s}.
// Every command carries {epoch, seq}; late joiners / reconnecting clients get the room state replayed and skip what they already ran.
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { presencePolicy, cmdKey } from '../public/js/clock.js';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const now = () => performance.timeOrigin + performance.now();
const MAX_MSG = 1 << 20;          // biggest message accepted from a client (after reassembly)
const MAX_QUEUE = 2 << 20;        // a client that stops reading is dropped once this much is waiting for it
const SOFT_QUEUE = 64 << 10;      // above this, non-essential messages (presence) are skipped for that client
const HB_EVERY = 5000, HB_DEAD = 20000, HELLO_WAIT = 10000;

function frame(op, payload) {
  payload = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | op, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, payload]);
}
const closeFrame = (code) => { const b = Buffer.alloc(2); b.writeUInt16BE(code); return frame(0x8, b); };

export function attachLive(server, { leaderPin = process.env.LEADER_PIN || '' } = {}) {
  const clients = new Map(); // id -> client
  const epoch = crypto.randomUUID().slice(0, 8);
  let seq = 0, primaryId = null;
  const room = { load: null, transport: null, brk: null }; // last commands, replayed to late joiners
  const recent = new Map(); // cmdKey -> time (duplicate scheduled commands from two leaders)
  const stats = { in: 0, out: 0, dropped: 0, dups: 0 };

  const kill = (c, code) => {
    if (c.dead) return; c.dead = true;
    if (code) { try { c.sock.write(closeFrame(code)); } catch {} }
    try { c.sock.end(); } catch {}
    setTimeout(() => { try { c.sock.destroy(); } catch {} }, 1000).unref?.();
    if (clients.delete(c.id) && c.hello) { if (c.role === 'leader') electPrimary(); presence(true); }
  };
  const write = (c, buf, soft = false) => {
    if (c.dead || c.sock.destroyed) return false;
    const q = c.sock.writableLength;
    if (q > MAX_QUEUE) { stats.dropped++; kill(c); return false; } // stopped reading: drop it rather than buffer forever
    if (soft && q > SOFT_QUEUE) return false;
    try { c.sock.write(buf); stats.out++; return true; } catch { return false; }
  };
  const send = (c, obj, soft) => write(c, frame(0x1, JSON.stringify(obj)), soft);
  const broadcast = (obj) => { const buf = frame(0x1, JSON.stringify(obj)); for (const c of clients.values()) if (c.hello) write(c, buf); };

  const pres = presencePolicy();
  const presence = (membership = false) => pres.poke(membership, (joined) => {
    const list = [...clients.values()].filter(c => c.hello).map(c => ({ id: c.id, role: c.role, name: c.name, inst: c.inst, ip: c.ip, status: c.status || {}, ...(c.role === 'leader' ? { primary: c.id === primaryId } : {}) }));
    const json = JSON.stringify(list); const buf = frame(0x1, `{"t":"presence","list":${json}}`); const t = now();
    let stale = false;
    for (const c of clients.values()) {
      if (!c.hello || c.presJson === json) continue;
      if (!pres.due(c, joined, json, t)) { stale = true; continue; }
      if (write(c, buf, true)) { c.presJson = json; c.presAt = t; } else stale = true;
    }
    return stale;
  });

  function electPrimary() {
    const leaders = [...clients.values()].filter(c => c.hello && c.role === 'leader').sort((a, b) => a.joined - b.joined);
    const next = leaders[0]?.id || null;
    if (next === primaryId) return;
    primaryId = next;
    for (const c of leaders) send(c, { t: 'role', primary: c.id === primaryId });
  }

  function handle(c, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'ping') return send(c, { t: 'pong', c0: msg.c0, s: c.rxAt, s2: now() });
    if (msg.t === 'hb') return;
    if (msg.t === 'hello') {
      if (c.hello) return;
      const local = /^(::1|127\.|::ffff:127\.)/.test(c.ip);
      const role = msg.role === 'leader' && (local || (leaderPin && msg.pin === leaderPin)) ? 'leader' : 'member';
      if (msg.role === 'leader' && role !== 'leader') send(c, { t: 'error', error: leaderPin ? 'Sai mã Leader' : 'Chỉ máy chạy server (Mac của Leader) mới làm Leader được' });
      // same device reconnecting (its old socket may not have noticed the drop yet): replace it
      const cid = typeof msg.cid === 'string' ? msg.cid.slice(0, 40) : '';
      if (cid) for (const o of clients.values()) if (o !== c && o.cid === cid) { o.replaced = true; kill(o); }
      Object.assign(c, { hello: true, role, cid, joined: now(), name: String(msg.name || '').slice(0, 40) || 'Thành viên', inst: String(msg.inst || '').slice(0, 20) });
      if (role === 'leader') electPrimary();
      send(c, { t: 'welcome', id: c.id, role, s: now(), epoch, primary: role === 'leader' ? c.id === primaryId : undefined });
      for (const m of [room.load, room.brk, room.transport].filter(Boolean).sort((a, b) => a.seq - b.seq)) send(c, m);
      presence(true);
      return;
    }
    if (!c.hello) return;
    if (msg.t === 'status') {
      const s = msg.status && typeof msg.status === 'object' ? msg.status : {};
      if (JSON.stringify(s).length > 2000) return;
      c.status = s; presence(); return;
    }
    if (msg.t === 'cmd' && c.role === 'leader' && typeof msg.cmd === 'string') {
      const key = cmdKey(msg); const t = now();
      if (key) {
        for (const [k, at] of recent) if (t - at > 15000) recent.delete(k);
        if (recent.has(key)) { stats.dups++; return; }
        recent.set(key, t);
      }
      const { pin, ...rest } = msg;
      const out = { ...rest, t: 'cmd', seq: ++seq, epoch, from: c.name, s: t };
      if (msg.cmd === 'load') { room.load = out; room.transport = null; room.brk = null; }
      if (msg.cmd === 'play') room.transport = out;
      if (msg.cmd === 'stop') { room.transport = out; room.brk = null; }
      if (msg.cmd === 'break') room.brk = out;
      if (msg.cmd === 'cue') { room.load = { ...out, cmd: 'load' }; room.transport = out; room.brk = null; }
      if (msg.cmd === 'end') { room.load = room.transport = room.brk = null; }
      broadcast(out);
    }
  }

  // RFC 6455 frame parser: partial TCP chunks, several frames per chunk, fragmentation (continuation frames,
  // control frames interleaved), 16/64-bit lengths, client masking required, close handshake, size limits.
  function onData(c, d) {
    c.lastRx = c.rxAt = now();
    c.buf = c.buf.length ? Buffer.concat([c.buf, d]) : d;
    while (!c.dead && c.buf.length >= 2) {
      const b0 = c.buf[0], b1 = c.buf[1];
      const fin = b0 & 0x80, op = b0 & 0x0f, masked = b1 & 0x80;
      if (b0 & 0x70) return kill(c, 1002); // reserved bits (no extensions negotiated)
      if (!masked) return kill(c, 1002);   // clients must mask
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (c.buf.length < 4) return; len = c.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (c.buf.length < 10) return; const big = c.buf.readBigUInt64BE(2); if (big > BigInt(MAX_MSG)) return kill(c, 1009); len = Number(big); off = 10; }
      const ctrl = op & 0x8;
      if (ctrl && (!fin || len > 125)) return kill(c, 1002);
      if (len > MAX_MSG || (!ctrl && c.fragLen + len > MAX_MSG)) return kill(c, 1009);
      const need = off + 4 + len;
      if (c.buf.length < need) return;
      const m = c.buf.subarray(off, off + 4);
      const payload = Buffer.from(c.buf.subarray(off + 4, need));
      for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3];
      c.buf = c.buf.subarray(need);
      if (op === 0x8) { // close: echo the code, then end
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        return kill(c, code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1000);
      }
      if (op === 0x9) { write(c, frame(0xA, payload)); continue; }
      if (op === 0xA) continue;
      if (op === 0x0) { // continuation
        if (!c.frag) return kill(c, 1002);
        c.frag.push(payload); c.fragLen += payload.length;
        if (!fin) continue;
        const whole = Buffer.concat(c.frag); const text = c.fragOp === 0x1; c.frag = null; c.fragLen = 0;
        if (text) message(c, whole);
        continue;
      }
      if (op === 0x1 || op === 0x2) {
        if (c.frag) return kill(c, 1002); // new data frame inside a fragmented message
        if (!fin) { c.frag = [payload]; c.fragLen = payload.length; c.fragOp = op; continue; }
        if (op === 0x1) message(c, payload);
        continue;
      }
      return kill(c, 1002); // unknown opcode
    }
  }
  function message(c, buf) {
    stats.in++;
    let msg; try { msg = JSON.parse(buf.toString('utf8')); } catch { return; }
    try { handle(c, msg); } catch (e) { console.error('live:', e.message); }
  }

  server.on('upgrade', (req, sock) => {
    if (!req.url.startsWith('/ws')) return sock.destroy();
    const key = req.headers['sec-websocket-key'];
    if (!key || !/websocket/i.test(req.headers.upgrade || '')) return sock.destroy();
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 10000);
    const fwd = !!(req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip']); // came through a tunnel → never local
    const c = { id: crypto.randomUUID().slice(0, 8), sock, ip: fwd ? 'remote' : (req.socket.remoteAddress || ''), buf: Buffer.alloc(0), hello: false, frag: null, fragLen: 0, lastRx: now(), born: now() };
    clients.set(c.id, c);
    const close = () => kill(c);
    sock.on('error', close); sock.on('close', close); sock.on('end', close);
    sock.on('data', (d) => onData(c, d));
  });

  // heartbeat: ping idle sockets (browsers answer protocol pings even in a background tab), drop dead ones
  const hb = setInterval(() => {
    const t = now();
    for (const c of clients.values()) {
      if (!c.hello && t - c.born > HELLO_WAIT) { kill(c, 1008); continue; }
      if (t - c.lastRx > HB_DEAD) { kill(c); continue; }
      if (t - c.lastRx > HB_EVERY - 500) write(c, frame(0x9, Buffer.alloc(0)), true);
    }
  }, HB_EVERY);
  hb.unref?.();
  server.on('close', () => { clearInterval(hb); pres.stop(); });

  return { clients, room, stats, epoch };
}
