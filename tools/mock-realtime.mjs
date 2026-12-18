#!/usr/bin/env node
// Local stand-in for Supabase Realtime (Broadcast only) for tests: the Phoenix channel protocol subset BandRoom's
// relay.js speaks (serializer vsn 1.0.0, JSON objects), with injected one-way latency + jitter, order kept per socket.
//
//   node tools/mock-realtime.mjs [port=8800] [--lat 30-100]      (one-way ms, sender → receiver)
//   app: localStorage br.relay.url = 'ws://127.0.0.1:8800'
//
// HTTP: GET /stats (message counts the way Supabase bills them: 1 per broadcast sent + 1 per recipient),
//       GET /reset (zero the counters), GET /kill (drop every socket: a server / network blip),
//       GET /block?ms=N (refuse new sockets for N ms).
// Strict on shapes (bad join / push → phx_reply error), so protocol mistakes in the client show up in tests.
import http from 'node:http';
import crypto from 'node:crypto';

const args = process.argv.slice(2);
const PORT = +(args.find(a => /^\d+$/.test(a)) || 8800);
const li = args.indexOf('--lat'); const [LO, HI] = (li >= 0 ? args[li + 1] : '30-100').split('-').map(Number);
const lat = () => LO + Math.random() * (HI - LO);

const frame = (s) => { const p = Buffer.from(s); const n = p.length; let h; if (n < 126) h = Buffer.from([0x81, n]); else if (n < 65536) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 126; h.writeUInt16BE(n, 2); } else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); } return Buffer.concat([h, p]); };
const socks = new Set(); const topics = new Map(); // topic → Set(sock)
let blockUntil = 0;
const S = { t0: Date.now(), total: 0, sends: 0, deliveries: 0, joins: 0, heartbeats: 0, byT: {}, perSec: new Map(), errors: [] };
const count = (n, t) => {
  S.total += n; S.byT[t] = (S.byT[t] || 0) + n;
  const sec = Math.floor(Date.now() / 1000); S.perSec.set(sec, (S.perSec.get(sec) || 0) + n);
  for (const k of S.perSec.keys()) if (k < sec - 600) S.perSec.delete(k);
};
function out(sock, obj, delay = lat()) { // order-preserving delayed delivery
  const at = Math.max(sock.q || 0, Date.now() + delay); sock.q = at;
  setTimeout(() => { if (!sock.destroyed) sock.write(frame(JSON.stringify(obj))); }, at - Date.now());
}
const reply = (sock, m, status, response = {}) => out(sock, { topic: m.topic, event: 'phx_reply', payload: { status, response }, ref: m.ref ?? null, join_ref: m.join_ref ?? null }, 5);
const err = (sock, m, reason) => { S.errors.push(reason + ' ' + JSON.stringify(m).slice(0, 200)); if (S.errors.length > 50) S.errors.shift(); reply(sock, m, 'error', { reason }); };

function onMsg(sock, txt) {
  let m; try { m = JSON.parse(txt); } catch { return err(sock, { topic: 'phoenix' }, 'not json'); }
  if (!m || typeof m.topic !== 'string' || typeof m.event !== 'string' || typeof m.payload !== 'object') return err(sock, m || {}, 'bad message');
  if (m.topic === 'phoenix') {
    if (m.event === 'heartbeat') { S.heartbeats++; return reply(sock, m, 'ok'); }
    return err(sock, m, 'unknown phoenix event');
  }
  if (!m.topic.startsWith('realtime:')) return err(sock, m, 'topic must start with realtime:');
  if (m.event === 'phx_join') {
    const c = m.payload?.config;
    if (!m.ref || m.join_ref !== m.ref) return err(sock, m, 'join needs ref = join_ref');
    if (!c || typeof c.broadcast !== 'object' || c.broadcast.self !== false || typeof c.presence !== 'object' || c.private !== false) return err(sock, m, 'bad join config');
    if ('access_token' in m.payload && typeof m.payload.access_token !== 'string') return err(sock, m, 'bad access_token');
    sock.joined.set(m.topic, m.join_ref);
    let set = topics.get(m.topic); if (!set) topics.set(m.topic, set = new Set()); set.add(sock);
    S.joins++; return reply(sock, m, 'ok', { postgres_changes: [] });
  }
  if (sock.joined.get(m.topic) == null) return err(sock, m, 'unmatched topic');
  if (m.event === 'phx_leave') {
    sock.joined.delete(m.topic); topics.get(m.topic)?.delete(sock);
    reply(sock, m, 'ok'); out(sock, { topic: m.topic, event: 'phx_close', payload: {}, ref: m.join_ref, join_ref: m.join_ref }, 5); return;
  }
  if (m.event === 'broadcast') {
    const p = m.payload;
    if (p.type !== 'broadcast' || typeof p.event !== 'string' || typeof p.payload !== 'object') return err(sock, m, 'bad broadcast payload');
    if (m.join_ref !== sock.joined.get(m.topic)) return err(sock, m, 'stale join_ref');
    const rcpt = [...(topics.get(m.topic) || [])].filter(o => o !== sock); // self: false
    count(1 + rcpt.length, p.payload?.t || '?'); S.sends++; S.deliveries += rcpt.length;
    const d1 = lat() / 2; // sender → server; server → each receiver adds its own half
    for (const o of rcpt) out(o, { topic: m.topic, event: 'broadcast', payload: p, ref: null }, d1 + lat() / 2);
    return;
  }
  return err(sock, m, 'unsupported event ' + m.event);
}

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/stats') {
    const secs = [...S.perSec.entries()].sort((a, b) => a[0] - b[0]);
    const now = Math.floor(Date.now() / 1000); const last60 = secs.filter(([k]) => k >= now - 60 && k < now).reduce((a, [, v]) => a + v, 0);
    return json({ secs: (Date.now() - S.t0) / 1000, total: S.total, sends: S.sends, deliveries: S.deliveries, joins: S.joins, heartbeats: S.heartbeats, byT: S.byT,
      peak1s: Math.max(0, ...secs.map(x => x[1])), avgLast60s: Math.round(last60 / 60 * 10) / 10, avgAll: Math.round(S.total / Math.max(1, (Date.now() - S.t0) / 1000) * 10) / 10,
      sockets: socks.size, channels: [...topics.values()].filter(s => s.size).length, errors: S.errors });
  }
  if (u.pathname === '/reset') { Object.assign(S, { t0: Date.now(), total: 0, sends: 0, deliveries: 0, joins: 0, heartbeats: 0, byT: {}, perSec: new Map() }); return json({ ok: true }); }
  if (u.pathname === '/kill') { const n = socks.size; for (const s of socks) s.destroy(); return json({ killed: n }); }
  if (u.pathname === '/block') { blockUntil = Date.now() + (+u.searchParams.get('ms') || 5000); return json({ until: blockUntil }); }
  res.writeHead(404); res.end();
});
srv.on('upgrade', (req, sock) => {
  const u = new URL(req.url, 'http://x');
  if (Date.now() < blockUntil || u.pathname !== '/realtime/v1/websocket' || !u.searchParams.get('apikey') || u.searchParams.get('vsn') !== '1.0.0') {
    sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return;
  }
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
  sock.setNoDelay(true); socks.add(sock); sock.joined = new Map(); let buf = Buffer.alloc(0);
  const gone = () => { socks.delete(sock); for (const t of sock.joined.keys()) topics.get(t)?.delete(sock); sock.joined.clear(); };
  sock.on('close', gone); sock.on('error', gone);
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return; let len = buf[1] & 127, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (buf.length < off + 4 + len) return;
      const op = buf[0] & 15; const mk = buf.subarray(off, off + 4); const p = Buffer.from(buf.subarray(off + 4, off + 4 + len)); for (let i = 0; i < p.length; i++) p[i] ^= mk[i & 3]; buf = buf.subarray(off + 4 + len);
      if (op === 8) { sock.destroy(); return; } if (op === 9) { sock.write(Buffer.concat([Buffer.from([0x8a, p.length]), p])); continue; } if (op !== 1) continue;
      onMsg(sock, p.toString());
    }
  });
});
srv.listen(PORT, '127.0.0.1', () => console.log(`mock realtime on ws://127.0.0.1:${PORT} (one-way ${LO}-${HI} ms)`));
