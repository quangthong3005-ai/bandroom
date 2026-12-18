// BandRoom Live Sync — pure helpers shared by the app (live.js) and tools/live-loadtest.mjs. No DOM, no audio.

// Clock offset to the room clock from ping/pong samples (NTP-style): c0 sent, s received by the room clock,
// s2 answered (room clock), c1 received → rtt = (c1 - c0) - (s2 - s), offset = ((s - c0) + (s2 - c1)) / 2.
// Receive times are event timestamps where available, so time a message waits behind other work on a busy main
// thread does not count as network delay. Only the lowest-round-trip samples are trusted (queueing / Wi-Fi retries
// only ever add delay) and their median offset is used — or, when all samples are consistent, the middle of the
// range every sample allows (each one bounds the offset to ±rtt/2).
// A clock step (phone suspended, Leader device changed) is detected when several good samples in a row
// disagree with the estimate; the window then restarts from them instead of waiting for old samples to age out.
export class ClockSync {
  // window: 16 samples ≈ 30 s at the steady 2 s cadence — short enough that crystal drift (tens of ppm) adds < 1 ms lag
  constructor({ window = 16 } = {}) { this.max = window; this.reset(); }
  reset() { this.samples = []; this.offset = this.offset ?? 0; this.rtt = null; this.n = 0; this.agree = 0; this._odd = []; this.steps = 0; }
  // usable once a few samples agree on a low round trip (or after enough samples, on a consistently slow link)
  get ready() { const n = this.samples.length; return (n >= 4 && this.agree >= 3) || n >= 8; }
  add(c0, s, c1, s2 = s) {
    if (!Number.isFinite(s2) || s2 < s || s2 - s > 1000) s2 = s;
    const rtt = (c1 - c0) - (s2 - s);
    if (!(rtt >= 0) || rtt > 10000 || !Number.isFinite(s)) return false;
    const smp = { rtt, off: ((s - c0) + (s2 - c1)) / 2, at: c1 };
    if (this.samples.length >= 4) {
      const minRtt = Math.min(...this.samples.map(x => x.rtt));
      const good = rtt <= minRtt * 2 + 6; // a sample whose delay is close to the best seen
      const far = Math.abs(smp.off - this.offset) > Math.max(4, rtt / 2 + 2); // outside what its own delay can explain
      if (good && far && (!this._odd.length || Math.sign(this._odd[0].off - this.offset) === Math.sign(smp.off - this.offset))) this._odd.push(smp);
      else if (good) this._odd = [];
      if (this._odd.length >= 3) { this.samples = this._odd.slice(); this._odd = []; this.steps++; this._estimate(); this.n++; return true; }
    }
    this.samples.push(smp);
    if (this.samples.length > this.max) this.samples.shift();
    this._estimate(); this.n++;
    return true;
  }
  _estimate() {
    const S = this.samples, by = S.slice().sort((a, b) => a.rtt - b.rtt);
    const minRtt = by[0].rtt;
    let best = by.filter(x => x.rtt <= minRtt + Math.max(1, minRtt * 0.25));
    this.agree = best.length;
    if (best.length < 3) best = by.slice(0, 3);
    const offs = best.map(x => x.off).sort((a, b) => a - b);
    const m = offs.length >> 1;
    this.offset = offs.length % 2 ? offs[m] : (offs[m - 1] + offs[m]) / 2;
    this.rtt = minRtt;
    // Each sample bounds the true offset to [off - rtt/2, off + rtt/2] (one-way delays are never negative).
    // Where all bounds overlap, the middle of the overlap is a tighter estimate on jittery links (Marzullo-style).
    let lo = -Infinity, hi = Infinity;
    for (const x of S) { lo = Math.max(lo, x.off - x.rtt / 2); hi = Math.min(hi, x.off + x.rtt / 2); }
    if (S.length >= 3 && lo <= hi) this.offset = (lo + hi) / 2;
  }
  // ping cadence: fast burst to converge, a steadier phase, then every 2 s
  // (and quick re-checks while a clock step is suspected).
  // slow = relay (via the band's Supabase server): every message counts against a monthly quota and the 60–250 ms
  // round trip makes a 50 ms burst pointless → gentle burst (10 phones reconnecting together stay near the 100 msgs/s
  // project limit), ~40 s at 1.5 s, then every 10 s once converged (≈0.4 counted msgs/s per member).
  pingDelay(n, slow = false) {
    if (slow) return n < 6 ? 400 : this._odd.length ? 600 : n < 30 ? 1500 : 10000;
    return n < 10 ? 50 : this._odd.length ? 150 : n < 30 ? 500 : 2000;
  }
}

// Status updates are sent only when something a person would see changes, or as a slow heartbeat.
export class StatusGate {
  // relay links use a quieter gate: heartbeat every 20 s, drift changes ≥ 5 ms, at most one drift-only update per 5 s
  constructor({ every = 5000, errStep = 3, minGap = 0 } = {}) { this.every = every; this.errStep = errStep; this.minGap = minGap; this.last = null; this.at = 0; }
  should(st, now = Date.now()) {
    const l = this.last;
    let send = !l || now - this.at >= this.every;
    if (!send) for (const k of Object.keys({ ...st, ...l })) {
      const a = st[k], b = l[k];
      if (k === 'err' || k === 'rtt') { if ((a == null) !== (b == null) || (a != null && Math.abs(a - b) >= (k === 'err' ? this.errStep : Math.max(5, Math.abs(b) * 0.25))) && now - this.at >= this.minGap) { send = true; break; } }
      else if (a !== b) { send = true; break; }
    }
    if (send) { this.last = { ...st }; this.at = now; }
    return send;
  }
}

// Presence fan-out policy (server and online hub): at most ~1/s, only to clients whose view changed;
// leaders get every change, members every change in who is connected, otherwise at most every 3 s.
export function presencePolicy({ minGap = 1000, joinGap = 250, memberGap = 3000 } = {}) {
  let timer = null, due = 0, last = 0, joined = false;
  return {
    // flush(joined) sends what is due and returns true if some recipient still has a stale view
    poke(membership, flush, clock = Date.now) {
      if (membership) joined = true;
      const now = clock();
      const at = Math.max(now + (membership ? 80 : 0), last + (joined ? joinGap : minGap));
      if (timer && due <= at) return;
      clearTimeout(timer); due = at;
      timer = setTimeout(() => { timer = null; last = clock(); const j = joined; joined = false; if (flush(j)) this.poke(false, flush, clock); }, at - now);
    },
    // c.gap: a slower per-client cadence (relay members: every message counts against the server quota)
    due(c, membership, json, now) { return c.presJson !== json && (c.role === 'leader' || membership || now - (c.presAt || 0) >= (c.gap || memberGap)); },
    stop() { clearTimeout(timer); timer = null; },
  };
}

// Commands the server/hub should drop because an identical one was just relayed (two leader tabs both
// chaining the setlist, a double click…). Scheduled commands are identical when they target the same instant.
export function cmdKey(m) {
  if (m.cmd === 'play' || m.cmd === 'break') return [m.cmd, m.songId || m.nextId || '', Math.round(+m.at || 0), Math.round((+m.pos || 0) * 1000), m.item ?? ''].join('|');
  if (m.cmd === 'load' && m.chain) return ['load', m.songId, m.sl, m.i].join('|');
  return null;
}
