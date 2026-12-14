// BandRoom Live Sync — minimal WebSocket server (RFC 6455, no dependencies) attached to the admin HTTP server.
// Roles: one or more "leader" clients (only from this Mac, or with LEADER_PIN) send commands; "member" clients follow.
// Clock sync: clients send {t:'ping', c0}, server answers {t:'pong', c0, s} with its monotonic clock (ms).
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const now = () => performance.now();

function frame(str) {
  const payload = Buffer.from(str);
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x81, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, payload]);
}

export function attachLive(server, { leaderPin = process.env.LEADER_PIN || '' } = {}) {
  const clients = new Map(); // id -> client
  let seq = 0;
  const room = { load: null, transport: null }; // last commands, replayed to late joiners

  const send = (c, obj) => { try { if (!c.sock.destroyed) c.sock.write(frame(JSON.stringify(obj))); } catch {} };
  const broadcast = (obj) => { for (const c of clients.values()) if (c.hello) send(c, obj); };
  let presT = null;
  const presence = () => {
    clearTimeout(presT);
    presT = setTimeout(() => {
      const list = [...clients.values()].filter(c => c.hello).map(c => ({ id: c.id, role: c.role, name: c.name, inst: c.inst, ip: c.ip, status: c.status || {} }));
      for (const c of clients.values()) if (c.hello) send(c, { t: 'presence', list });
    }, 150);
  };

  function handle(c, msg) {
    if (msg.t === 'ping') return send(c, { t: 'pong', c0: msg.c0, s: now() });
    if (msg.t === 'hello') {
      const local = /^(::1|127\.|::ffff:127\.)/.test(c.ip);
      let role = msg.role === 'leader' && (local || (leaderPin && msg.pin === leaderPin)) ? 'leader' : 'member';
      if (msg.role === 'leader' && role !== 'leader') send(c, { t: 'error', error: leaderPin ? 'Sai mã Leader' : 'Chỉ máy chạy server (Mac của Leader) mới làm Leader được' });
      Object.assign(c, { hello: true, role, name: String(msg.name || '').slice(0, 40) || 'Thành viên', inst: String(msg.inst || '').slice(0, 20) });
      send(c, { t: 'welcome', id: c.id, role, s: now() });
      if (room.load) send(c, room.load);
      if (room.transport) send(c, room.transport);
      presence();
      return;
    }
    if (msg.t === 'status') { c.status = msg.status || {}; presence(); return; }
    if (msg.t === 'cmd' && c.role === 'leader') {
      const out = { ...msg, t: 'cmd', seq: ++seq, from: c.name, s: now() };
      if (msg.cmd === 'load') { room.load = out; room.transport = null; }
      if (msg.cmd === 'play' || msg.cmd === 'stop') room.transport = out;
      if (msg.cmd === 'cue') { room.load = { ...out, cmd: 'load' }; room.transport = out; }
      broadcast(out);
    }
  }

  server.on('upgrade', (req, sock) => {
    if (!req.url.startsWith('/ws')) return sock.destroy();
    const key = req.headers['sec-websocket-key'];
    if (!key) return sock.destroy();
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sock.setNoDelay(true);
    const fwd = !!(req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip']); // came through a tunnel → never local
    const c = { id: crypto.randomUUID().slice(0, 8), sock, ip: fwd ? 'remote' : (req.socket.remoteAddress || ''), buf: Buffer.alloc(0), hello: false };
    clients.set(c.id, c);
    const close = () => { if (clients.delete(c.id)) presence(); try { sock.destroy(); } catch {} };
    sock.on('error', close); sock.on('close', close); sock.on('end', close);
    sock.on('data', (d) => {
      c.buf = Buffer.concat([c.buf, d]);
      while (c.buf.length >= 2) {
        const b0 = c.buf[0], b1 = c.buf[1];
        const op = b0 & 0x0f, masked = b1 & 0x80;
        let len = b1 & 0x7f, off = 2;
        if (len === 126) { if (c.buf.length < 4) return; len = c.buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (c.buf.length < 10) return; len = Number(c.buf.readBigUInt64BE(2)); off = 10; }
        if (len > 1 << 20) return close();
        const need = off + (masked ? 4 : 0) + len;
        if (c.buf.length < need) return;
        let payload = c.buf.subarray(off + (masked ? 4 : 0), need);
        if (masked) { const m = c.buf.subarray(off, off + 4); payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3]; }
        c.buf = c.buf.subarray(need);
        if (op === 0x8) return close();
        if (op === 0x9) { try { sock.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload])); } catch {} continue; }
        if (op !== 0x1) continue;
        try { handle(c, JSON.parse(payload.toString('utf8'))); } catch {}
      }
    });
  });
  return { clients, room };
}
