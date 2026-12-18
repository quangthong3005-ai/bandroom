// BandRoom relay transport: a minimal Supabase Realtime client (Broadcast only) over a raw WebSocket, no SDK.
// Used when phones on mobile data (carrier NAT) cannot open a direct WebRTC link to the Leader: both sides talk through
// the band's own Supabase project instead (the anon key is already public in the library).
// Wire format = Phoenix channels, serializer vsn 1.0.0 (JSON objects), as in @supabase/realtime-js + @supabase/phoenix:
//   → {topic:'realtime:<name>', event:'phx_join', payload:{config:{broadcast:{self,ack},presence:{key,enabled},postgres_changes:[],private}, access_token}, ref, join_ref}
//   ← {topic, event:'phx_reply', payload:{status:'ok'|'error', response:{…}}, ref}
//   → {topic, event:'broadcast', payload:{type:'broadcast', event:'m', payload:<ours>}, ref, join_ref}
//   ← {topic, event:'broadcast', payload:{type:'broadcast', event:'m', payload:<ours>}, ref:null}
//   → {topic:'phoenix', event:'heartbeat', payload:{}, ref} every 25 s (no reply before the next one → reconnect)
//   ← phx_close / phx_error (channel dropped by the server → rejoin), socket close → reconnect with backoff + rejoin all.
const HB_MS = 25000;
const isJwt = (k) => typeof k === 'string' && k.split('.').length === 3;

// base: the project URL (https://<project>.supabase.co) or a test server (ws://127.0.0.1:8800)
export function realtimeUrl(base, key) {
  const b = String(base).trim().replace(/\/+$/, '').replace(/^http(s?):\/\//, 'ws$1://');
  return `${b}/realtime/v1/websocket?apikey=${encodeURIComponent(key)}&vsn=1.0.0`;
}

export class Realtime {
  constructor(url, key) {
    this.url = url; this.key = key; this.chans = new Map(); this.n = 0; this.ws = null; this.up = false; this.tries = 0;
    this.closed = false; this.everUp = false; this.denied = ''; this.ls = new Set(); this.sent = 0; this.recv = 0;
    this._connect();
  }
  _ref() { return String(++this.n); }
  // socket up / down listeners (several users share one socket); returns an unsubscribe function
  onState(fn) { this.ls.add(fn); return () => this.ls.delete(fn); }
  _emit(up) { for (const f of [...this.ls]) try { f(up); } catch (e) { console.warn(e); } }
  _connect() {
    if (this.closed) return;
    let ws; try { ws = new WebSocket(this.url); } catch { this._down(); return; }
    this.ws = ws; this.hbRef = null;
    const to = setTimeout(() => { if (this.ws === ws && ws.readyState !== 1) this._down(); }, 10000);
    ws.onopen = () => {
      clearTimeout(to); if (this.ws !== ws) return;
      this.up = true; this.everUp = true; this.tries = 0; this._hb();
      for (const ch of this.chans.values()) ch._join();
      this._emit(true);
    };
    ws.onmessage = (e) => { if (this.ws !== ws) return; let m; try { m = JSON.parse(e.data); } catch { return; } this.recv++; this._msg(m, e.timeStamp); };
    ws.onclose = ws.onerror = () => { clearTimeout(to); if (this.ws === ws) this._down(); };
  }
  _down() {
    const ws = this.ws; this.ws = null; const was = this.up; this.up = false; clearTimeout(this.hbT);
    if (ws) { ws.onopen = ws.onclose = ws.onerror = ws.onmessage = null; try { ws.close(); } catch {} }
    for (const ch of this.chans.values()) ch._reset();
    if (was || !this.everUp) this._emit(false);
    if (this.closed) return;
    const d = Math.min(10000, 500 * 2 ** Math.min(this.tries++, 5)) * (1 + Math.random() * 0.3);
    clearTimeout(this.rt); this.rt = setTimeout(() => this._connect(), d);
  }
  // back from the lock screen / network came back: do not wait for the backoff
  wake() { if (!this.closed && !this.up) { clearTimeout(this.rt); this.tries = 0; if (!this.ws) this._connect(); } }
  _push(topic, event, payload, ref = null, join_ref = null) {
    if (!this.up) return false;
    try { this.ws.send(JSON.stringify({ topic, event, payload, ref, join_ref })); this.sent++; return true; } catch { return false; }
  }
  _hb() {
    clearTimeout(this.hbT);
    this.hbT = setTimeout(() => {
      if (!this.up) return;
      if (this.hbRef) { this._down(); return; } // previous heartbeat never answered: the socket is dead
      this.hbRef = this._ref(); this._push('phoenix', 'heartbeat', {}, this.hbRef); this._hb();
    }, HB_MS);
  }
  _msg(m, rx) {
    if (!m || typeof m !== 'object') return;
    if (m.topic === 'phoenix') { if (m.event === 'phx_reply' && m.ref === this.hbRef) this.hbRef = null; return; }
    this.chans.get(m.topic)?._msg(m, rx);
  }
  /** channel(name, {onmsg(obj, rxTimeStamp), onjoin(), onerror(reason)}) → {send(obj) → bool, leave(), joined} */
  channel(name, h = {}) {
    const topic = 'realtime:' + name;
    this.chans.get(topic)?.leave();
    clearTimeout(this.idleT);
    const ch = new Channel(this, name, topic, h); this.chans.set(topic, ch);
    if (this.up) ch._join(); else this.wake();
    return ch;
  }
  _idle() { clearTimeout(this.idleT); this.idleT = setTimeout(() => { if (!this.chans.size) this.close(); }, 30000); }
  close() { this.closed = true; clearTimeout(this.rt); clearTimeout(this.idleT); for (const ch of [...this.chans.values()]) ch.leave(); this._down(); }
}

class Channel {
  constructor(rt, name, topic, h) { this.rt = rt; this.name = name; this.topic = topic; this.h = h; this.joined = false; this.joinRef = null; this.left = false; }
  _join() {
    if (this.left || !this.rt.up) return;
    clearTimeout(this.t);
    this.joinRef = this.rt._ref();
    const payload = { config: { broadcast: { self: false, ack: false }, presence: { key: '', enabled: false }, postgres_changes: [], private: false } };
    if (isJwt(this.rt.key)) payload.access_token = this.rt.key;
    this.rt._push(this.topic, 'phx_join', payload, this.joinRef, this.joinRef);
    this.t = setTimeout(() => { if (!this.joined) this._again(3000); }, 10000); // no reply: try again
  }
  _reset() { this.joined = false; this.joinRef = null; clearTimeout(this.t); }
  _again(ms) { this._reset(); if (this.left) return; this.t = setTimeout(() => this._join(), ms * (1 + Math.random() * 0.3)); }
  _msg(m, rx) {
    if (m.event === 'phx_reply') {
      if (m.ref !== this.joinRef || this.joined) return; // replies to our broadcasts (ack off) are ignored
      clearTimeout(this.t);
      if (m.payload?.status === 'ok') { this.joined = true; this.rt.denied = ''; try { this.h.onjoin?.(); } catch (e) { console.warn(e); } }
      else { const r = m.payload?.response?.reason || m.payload?.response?.message || 'join refused'; this.rt.denied = String(r); try { this.h.onerror?.(this.rt.denied); } catch {} this._again(5000); }
      return;
    }
    if (m.event === 'broadcast') { const p = m.payload; if (this.joined && p && p.event === 'm' && p.payload) try { this.h.onmsg?.(p.payload, rx); } catch (e) { console.warn(e); } return; }
    if (m.event === 'phx_close' || m.event === 'phx_error') {
      if (m.join_ref && this.joinRef && m.join_ref !== this.joinRef) return; // about an older join of this topic
      if (!this.left) { try { this.h.onerror?.(m.event); } catch {} this._again(1000); }
      return;
    }
    if (m.event === 'system' && m.payload?.status === 'error') { try { this.h.onerror?.(m.payload.message || 'system error'); } catch {} }
  }
  send(obj) {
    if (!this.joined || this.left) return false;
    return this.rt._push(this.topic, 'broadcast', { type: 'broadcast', event: 'm', payload: obj }, this.rt._ref(), this.joinRef);
  }
  leave() {
    if (this.left) return; this.left = true;
    if (this.joined) this.rt._push(this.topic, 'phx_leave', {}, this.rt._ref(), this.joinRef);
    this._reset();
    if (this.rt.chans.get(this.topic) === this) this.rt.chans.delete(this.topic);
    if (!this.rt.chans.size) this.rt._idle();
  }
}
