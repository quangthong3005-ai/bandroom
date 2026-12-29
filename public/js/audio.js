// BandRoom audio engine: sample-accurate multi-stem player + click + metronome (Web Audio API)
import { buildTimeline, barAt, nextBeat, beatSec, isCompound } from './theory.js';

let ctx = null;
let unlocked = false;

/* ---------------- output device & routing (leader Mac → audio interface) ----------------
   br.out = { on: bool, sinkId: '', routes: { backing: '1-2', count: '3-4', click: 'count', sheet: 'click' } }
   route spec: '1-2' = stereo pair to outputs 1/2 · '3' = mono to output 3 · 'off'
               'dev:<deviceId>' = stereo to ANOTHER output device (e.g. click → wired headphones while the sheet
               plays on the laptop speakers). That path goes AudioContext → MediaStream → <audio>.setSinkId(), which
               adds a little latency; br.out.devComp (ms) delays the main device (or, if negative, the other devices)
               so both line up — set it by ear with "Thử đồng bộ".                                         */
export const DEFAULT_ROUTES = { backing: '1-2', count: '3-4', click: 'count', sheet: 'click' };
export function outPrefs() { try { return JSON.parse(localStorage.getItem('br.out')) || {}; } catch { return {}; } }
export function routingOn() { return !!outPrefs().on; }
export function setOutPrefs(patch) {
  const before = outPrefs(); const next = { ...before, ...patch, routes: { ...DEFAULT_ROUTES, ...(before.routes || {}), ...(patch.routes || {}) } };
  localStorage.setItem('br.out', JSON.stringify(next));
  applyComp(); // offset (or routes using another device) may have changed
  if (ctx && (next.sinkId || '') !== (before.sinkId || '') && ctx.setSinkId) ctx.setSinkId(next.sinkId || '').catch(() => {}).finally(() => { router = null; window.dispatchEvent(new Event('br-routing')); });
  else { if (!next.on !== !before.on) router = null; window.dispatchEvent(new Event('br-routing')); }
  return next;
}
export function routeFor(name) {
  const r = { ...DEFAULT_ROUTES, ...(outPrefs().routes || {}) };
  let v = r[name] ?? r.backing;
  for (let i = 0; i < 4 && ['backing', 'count', 'click', 'sheet'].includes(v); i++) v = r[v]; // "follow another channel" chains (sheet → click → count)
  return /^(\d+(-\d+)?|off|dev:.+)$/.test(v || '') ? v : '1-2';
}

export function getCtx() {
  if (ctx && ctx.state === 'closed') { ctx = null; router = null; }
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    const lowMem = localStorage.getItem('br.lowmem') === '1';
    const op = outPrefs();
    const opts = { latencyHint: 'interactive' };
    if (lowMem && !op.on) opts.sampleRate = 32000;
    if (op.sinkId) opts.sinkId = op.sinkId;
    try { ctx = new AC(opts); }
    catch { try { delete opts.sinkId; ctx = new AC(opts); if (op.sinkId && ctx.setSinkId) ctx.setSinkId(op.sinkId).catch(() => {}); } catch { ctx = new AC(); } }
    // iOS: play through the silent switch (Safari 17+)
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  }
  if (ctx.state !== 'running') ctx.resume().catch(() => {}); // 'suspended' or iOS 'interrupted' (call, Siri, another app, screen lock)
  return ctx;
}
// Self-heal: an AudioContext can come back from the background "running" but frozen (iOS), or stay interrupted.
// After a start, check the clock really moves; if not, throw the context away and let the views rebuild (no app reset needed).
let healing = null;
export function checkAudioAlive() {
  const c = ctx; if (!c || healing) return;
  const t0 = c.currentTime, w0 = performance.now();
  healing = setTimeout(() => {
    healing = null;
    if (ctx !== c) return;
    const moved = c.currentTime - t0, wall = (performance.now() - w0) / 1000;
    if (c.state === 'running' && moved > wall * 0.5) return;
    c.resume().catch(() => {}).finally(() => setTimeout(() => {
      if (ctx !== c || (c.state === 'running' && c.currentTime - t0 > 0.2)) return;
      try { c.close(); } catch {}
      ctx = null; router = null; unlocked = false;
      window.dispatchEvent(new Event('br-ctx-reset'));
    }, 250));
  }, 700);
}
if (typeof document !== 'undefined') {
  const wake = () => { if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {}); if (keepAlive?.paused && unlocked) keepAlive.play().catch(() => {}); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  window.addEventListener('pageshow', wake);
  document.addEventListener('pointerdown', wake, { capture: true, passive: true });
  document.addEventListener('keydown', wake, { capture: true });
}

let router = null;
function getRouter() {
  const c = getCtx();
  if (router && router.ctx === c) return router;
  const max = Math.max(2, Math.min(32, c.destination.maxChannelCount || 2));
  try { c.destination.channelCount = max; c.destination.channelCountMode = 'explicit'; c.destination.channelInterpretation = 'discrete'; } catch {}
  const n = c.destination.channelCount || 2;
  router = { ctx: c, n, merger: c.createChannelMerger(n), delay: c.createDelay(1) };
  try { router.delay.channelCount = n; router.delay.channelCountMode = 'explicit'; router.delay.channelInterpretation = 'discrete'; } catch {}
  router.merger.connect(router.delay); router.delay.connect(c.destination);
  applyComp();
  return router;
}
/* ---- other output devices (one stereo bus per device) ---- */
const devBuses = new Map(); // deviceId -> { ctx, gain, delay, dest, el }
function devBus(id) {
  const c = getCtx(); let b = devBuses.get(id);
  if (b && b.ctx === c) return b;
  if (b) { try { b.el.pause(); b.el.srcObject = null; } catch {} }
  const gain = stereoGain(c), delay = c.createDelay(1), dest = c.createMediaStreamDestination();
  gain.connect(delay); delay.connect(dest);
  const el = new Audio(); el.autoplay = true; el.srcObject = dest.stream;
  if (el.setSinkId) el.setSinkId(id).catch(() => window.dispatchEvent(new CustomEvent('br-devfail', { detail: id })));
  el.play().catch(() => {}); // resumed again by unlockAudio() on the next tap if the browser blocked it
  b = { ctx: c, gain, delay, dest, el }; devBuses.set(id, b); applyComp();
  return b;
}
export const canRouteToDevices = () => typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
// ms the other-device path lags; >0 → delay the main device, <0 → delay the other devices
export function applyComp() {
  const ms = +(outPrefs().devComp ?? 0) || 0; const t = (x) => Math.max(0, Math.min(0.5, x / 1000));
  const anyDev = devBuses.size > 0 && routingOn() && ['backing', 'count', 'click', 'sheet'].some(k => /^dev:/.test(routeFor(k))); // only while a channel really goes to another device
  if (router) router.delay.delayTime.value = anyDev ? t(ms) : 0;
  for (const b of devBuses.values()) b.delay.delayTime.value = t(-ms);
}
function resumeDevBuses() { for (const b of devBuses.values()) if (b.el.paused) b.el.play().catch(() => {}); }

// number of physical outputs of the current device (2 when routing is off)
export function outChannels() { return routingOn() ? getRouter().n : 2; }
export function deviceChannels() { try { return Math.max(2, getCtx().destination.maxChannelCount || 2); } catch { return 2; } }
// a stereo bus: explicit 2 channels so mono clicks/buffers are spread to L+R (no surprise when the destination is discrete)
export function stereoGain(c = getCtx()) { const g = c.createGain(); g.channelCount = 2; g.channelCountMode = 'explicit'; g.channelInterpretation = 'speakers'; return g; }
// connect a stereo node to physical outputs; returns an undo function
export function connectRoute(node, spec) {
  const c = getCtx();
  if (!routingOn()) { node.connect(c.destination); return () => { try { node.disconnect(); } catch {} }; }
  const R = getRouter(); const extra = [];
  if (/^dev:/.test(spec || '')) { const b = devBus(spec.slice(4)); node.connect(b.gain); return () => { try { node.disconnect(b.gain); } catch { try { node.disconnect(); } catch {} } }; }
  let m = /^(\d+)(?:-(\d+))?$/.exec(spec || '');
  if (m && (+m[1] > R.n || (m[2] && +m[2] > R.n))) m = /^(\d+)-(\d+)$/.exec('1-2'); // this device has fewer outputs (e.g. laptop): fall back to 1-2
  if (m && +m[1] <= R.n) {
    if (m[2] && +m[2] <= R.n) { const sp = c.createChannelSplitter(2); node.connect(sp); sp.connect(R.merger, 0, +m[1] - 1); sp.connect(R.merger, 1, +m[2] - 1); extra.push(sp); }
    else node.connect(R.merger, 0, +m[1] - 1); // mono: (L+R)/2
  }
  return () => { try { node.disconnect(); } catch {} extra.forEach(x => { try { x.disconnect(); } catch {} }); };
}
// shared output for previews (score playback, note preview) — follows the backing route
let _so = null, _soUnroute = null;
export function stereoOut() {
  const c = getCtx();
  if (!_so || _so.context !== c) {
    _so = stereoGain(c);
    const wire = () => { _soUnroute?.(); _soUnroute = connectRoute(_so, routingOn() ? routeFor('backing') : '1-2'); };
    wire(); window.addEventListener('br-routing', wire);
  }
  return _so;
}

// Must be called from a user gesture. Also plays a silent <audio> so older iOS routes Web Audio as "playback".
let keepAlive = null;
export function unlockAudio() {
  const c = getCtx();
  if (c.state !== 'running') c.resume().catch(() => {});
  if (keepAlive?.paused) keepAlive.play().catch(() => {}); // iOS pauses the keep-alive element after an interruption
  resumeDevBuses();
  if (unlocked) { checkAudioAlive(); return c; }
  unlocked = true;
  try {
    const b = c.createBuffer(1, 1, c.sampleRate);
    const s = c.createBufferSource(); s.buffer = b; s.connect(c.destination); s.start(0);
  } catch {}
  try {
    if (!keepAlive) { keepAlive = new Audio(silentWavUrl()); keepAlive.loop = true; keepAlive.volume = 0.01; keepAlive.setAttribute('playsinline', ''); }
    keepAlive.play().catch(() => {});
  } catch {}
  checkAudioAlive();
  return c;
}

let _silent = null;
function silentWavUrl() {
  if (_silent) return _silent;
  const n = 800, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  _silent = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  return _silent;
}

// Short woodblock-like click
export function scheduleClick(c, dest, t, accent, level = 1) {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = 'triangle';
  o.frequency.setValueAtTime(accent ? 1760 : 1175, t);
  const peak = Math.max(0.0002, (accent ? 1 : 0.7) * level);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
  o.connect(g); g.connect(dest);
  o.start(t); o.stop(t + 0.08);
}

export function parseTimeSig(ts) {
  const m = String(ts || '4/4').match(/(\d+)\s*\/\s*(\d+)/);
  return m ? { beats: +m[1], unit: +m[2] } : { beats: 4, unit: 4 };
}

/* ---------------- decoded-audio cache (preloading the next song of a setlist) ---------------- */
const decodeCache = new Map(); // file -> { pr: Promise<AudioBuffer>, bytes }
const DECODE_LIMIT = 1.4e9; // bytes of decoded float32 audio kept in RAM (≈ 6–8 full-length stereo songs at 48 kHz)
function evictDecoded(keep) {
  let total = 0; for (const v of decodeCache.values()) total += v.bytes;
  for (const [k, v] of decodeCache) {
    if (total <= DECODE_LIMIT && decodeCache.size <= 16) break;
    if (k === keep || !v.bytes) continue;
    decodeCache.delete(k); total -= v.bytes;
  }
}
export function decodeCached(file, getBuffer) {
  if (decodeCache.has(file)) { const v = decodeCache.get(file); decodeCache.delete(file); decodeCache.set(file, v); return v.pr; }
  const ent = { pr: null, bytes: 0 };
  ent.pr = (async () => { let ab = await getBuffer(file); if (!ab) throw new Error('missing'); const buf = await getCtx().decodeAudioData(ab); ab = null; ent.bytes = buf.length * buf.numberOfChannels * 4; evictDecoded(file); return buf; })();
  ent.pr.catch(() => decodeCache.delete(file));
  decodeCache.set(file, ent);
  return ent.pr;
}
export function preloadStems(stems, getBuffer) { for (const st of stems || []) decodeCached(st.file, getBuffer).catch(() => {}); }

/* ---------------- Stem player ---------------- */
export class StemPlayer extends EventTarget {
  constructor() {
    super();
    this.ctx = getCtx();
    // output buses: main (practice stems) · backing · count · click — each routed to its own outputs on the leader Mac
    this.buses = Object.fromEntries(['main', 'backing', 'count', 'click'].map(k => [k, stereoGain(this.ctx)]));
    this.master = this.buses.main; this.clickOut = this.buses.click;
    this.clickBus = this.ctx.createGain();
    this.clickBus.connect(this.clickOut);
    this._unroute = [];
    this._wire = () => {
      this._unroute.forEach(u => u()); this._unroute = [];
      const ro = routingOn();
      for (const [k, g] of Object.entries(this.buses)) this._unroute.push(connectRoute(g, ro ? routeFor(k === 'main' ? 'backing' : k) : '1-2'));
    };
    this._wire(); window.addEventListener('br-routing', this._wire);
    this.stems = [];
    this.sources = [];
    this.duration = 0;
    this.bpm = 0; this.beats = 4; this.offset = 0;
    this.playing = false;
    this.pos = 0; this.startCtx = 0; this.startPos = 0;
    this.loop = { on: false, a: 0, b: 0 };
    this.clickOn = false; this.clickVol = 0.8; this.clickRate = 1; // 2 = double-time click, 0.5 = half-time
    this.countInBars = 0;
    this.beatQueue = [];
    this.timer = null;
    this.disposed = false;
  }

  // song: {bpm, timeSig, offset, chart} — click/count-in follow the song's tempo & meter map
  setSongInfo(song) {
    this.tl = buildTimeline(song);
    this.bpm = this.tl.noTempo ? 0 : this.tl.first.bpm;
    this.beats = this.tl.first.ts.beats;
    this.offset = +song.offset || 0;
  }

  // next click at/after song position pos (respects clickRate ×2 ×3 ÷2 ÷3)
  _nextClick(pos) { const ev = nextClickEv(this.tl, pos - this.offset, this.clickRate || 1); return { ...ev, p: ev.t + this.offset }; }

  // Count-in plan: N bars ending at the downbeat of the bar that contains pos (or bar 1 if pos is before it)
  _countIn(pos, n) {
    let t = pos - this.offset;
    const origin = 0;
    let downT, bar;
    if (t <= origin + 0.01) { downT = origin; bar = barAt(this.tl, 0); }
    else { bar = barAt(this.tl, t); downT = bar.t; }
    const bd = bar.beatDur, B = bar.full;
    const clicks = [];
    for (let k = 0; k < n * B; k++) clicks.push({ dt: -(n * B - k) * bd, beat: k % B, accent: k % B === 0, n: n * B - k });
    return { downPos: this.offset + downT, lead: n * B * bd, clicks, snapPos: t > origin + 0.01 ? this.offset + downT : pos, bd, nameLead: isCompound({ beats: B, unit: bar.unit }) ? 3 * bd : bd, mid: t > origin + 0.01 };
  }

  async load(defs, getBuffer, onProgress) {
    let done = 0;
    const results = await Promise.all(defs.map(async (d) => {
      let buffer = null, error = null;
      try {
        buffer = await decodeCached(d.file, getBuffer);
      } catch (e) { error = e; }
      done++; onProgress && onProgress(done / defs.length);
      return { d, buffer, error };
    }));
    if (this.disposed) return;
    for (const { d, buffer, error } of results) {
      const gain = this.ctx.createGain();
      gain.connect(this.buses[d.name === 'backing' || d.name === 'count' ? d.name : 'main']);
      this.stems.push({ name: d.name, label: d.label || d.name, file: d.file, buffer, error, gain, vol: 1, mute: false, solo: false });
      if (buffer) this.duration = Math.max(this.duration, buffer.duration);
    }
    this.applyGains();
    this.peaks = this.computePeaks(600);
  }

  computePeaks(bins) {
    const out = new Float32Array(bins);
    if (!this.duration) return out;
    for (const s of this.stems) {
      if (!s.buffer) continue;
      const sr = s.buffer.sampleRate;
      for (let ch = 0; ch < s.buffer.numberOfChannels; ch++) {
        const data = s.buffer.getChannelData(ch);
        const perBin = (this.duration * sr) / bins;
        const step = Math.max(1, Math.floor(perBin / 200));
        for (let b = 0; b < bins; b++) {
          const st = Math.floor(b * perBin), en = Math.min(data.length, Math.floor((b + 1) * perBin));
          let m = 0;
          for (let i = st; i < en; i += step) { const v = Math.abs(data[i]); if (v > m) m = v; }
          out[b] += m;
        }
      }
    }
    let max = 0; for (const v of out) max = Math.max(max, v);
    if (max > 0) for (let i = 0; i < bins; i++) out[i] = Math.sqrt(out[i] / max);
    return out;
  }

  applyGains() {
    const anySolo = this.stems.some(s => s.solo);
    const t = this.ctx.currentTime;
    for (const s of this.stems) {
      const target = (s.mute || (anySolo && !s.solo)) ? 0 : s.vol;
      s.gain.gain.setTargetAtTime(target, t, 0.012);
    }
    this.clickBus.gain.setTargetAtTime(this.clickVol, t, 0.012);
  }

  currentPos() {
    if (!this.playing) return this.pos;
    const el = this.ctx.currentTime - this.startCtx;
    if (el < 0) return this.startPos;
    let p = this.startPos + el * (this.rate || 1);
    const L = this.loop;
    if (L.on && L.b > L.a && p >= L.b) p = L.a + ((p - L.b) % (L.b - L.a));
    return Math.min(p, this.duration);
  }

  isCountingIn() { return this.playing && this.ctx.currentTime < this.startCtx; }

  play(withCountIn = true) {
    if (this.playing || !this.duration) return;
    let p = this.pos;
    if (p >= this.duration - 0.05) p = this.loop.on ? this.loop.a : 0;
    this._start(p, withCountIn && this.countInBars > 0 && this.bpm > 0);
  }

  pause() {
    if (!this.playing) return;
    this.pos = this.currentPos();
    this._halt();
    this.dispatchEvent(new Event('state'));
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  seek(p) {
    p = Math.max(0, Math.min(this.duration, p));
    if (this.loop.on && (p < this.loop.a || p >= this.loop.b)) {
      // seeking outside the loop turns it off
      this.loop.on = false;
      this.dispatchEvent(new Event('loop'));
    }
    if (this.playing) { this._halt(); this._start(p, false); }
    else { this.pos = p; this.dispatchEvent(new Event('state')); }
  }

  setLoop(a, b, on = true) {
    a = Math.max(0, a); b = Math.min(this.duration, b);
    if (b - a < 0.25) on = false;
    this.loop = { on, a, b };
    const p = this.currentPos();
    const target = on && (p < a || p >= b) ? a : p;
    if (this.playing) { this._halt(); this._start(target, false); }
    else this.pos = target;
    this.dispatchEvent(new Event('loop'));
  }

  // Start so that song position `pos` is heard at AudioContext time `ctxStart` (used by Live Sync).
  playAt(ctxStart, pos, countInBars = 0) {
    if (!this.duration) return;
    if (this.playing) this._halt();
    const c = this.ctx;
    if (c.state === 'suspended') c.resume();
    const now = c.currentTime + 0.03;
    this.beatQueue = [];
    pos = Math.max(0, pos);
    if (ctxStart < now) { pos += now - ctxStart; ctxStart = now; }
    if (pos >= this.duration - 0.01) { this.pos = 0; this.dispatchEvent(new Event('state')); return; }
    if (countInBars && this.bpm) {
      const ci = this._countIn(pos, countInBars);
      const downCtx = ctxStart + (ci.downPos - pos);
      for (const k of ci.clicks) {
        const t = downCtx + k.dt;
        if (t < now) continue;
        if (!this.silentCountIn) scheduleClick(c, this.clickOut, t, k.accent, 0.9);
        this.beatQueue.push({ t, beat: k.beat, countIn: true, n: k.n });
      }
    }
    this._launch(ctxStart, pos);
  }

  // Tiny speed change to pull back clock drift (Live Sync). r ≈ 1 ± 0.002 is inaudible.
  setRate(r) {
    if (!this.playing) { this.rate = 1; return; }
    const now = this.ctx.currentTime;
    if (now < this.startCtx) return;
    const p = this.currentPos();
    this.startPos = p; this.startCtx = now;
    for (const s of this.sources) { try { s.playbackRate.setValueAtTime(r, now); } catch {} }
    this.schedCtx = now + (this.schedPos - p) / r;
    this.rate = r;
  }

  setOutput(on) { for (const b of Object.values(this.buses)) b.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.02); }
  // chained setlist: the outgoing song's tail fades out when the next one starts
  fadeOutAt(ctxT, dur = 0.3) { const t = Math.max(this.ctx.currentTime, ctxT); for (const b of Object.values(this.buses)) { const g = b.gain; try { g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + dur); } catch {} } }

  _launch(startCtx, pos) {
    const c = this.ctx;
    this.clickEndPos = null;
    this.rate = 1;
    this.sources = [];
    for (const s of this.stems) {
      if (!s.buffer) continue;
      const src = c.createBufferSource();
      src.buffer = s.buffer;
      if (this.loop.on) { src.loop = true; src.loopStart = this.loop.a; src.loopEnd = Math.min(this.loop.b, s.buffer.duration); }
      src.connect(s.gain);
      if (pos < s.buffer.duration || this.loop.on) src.start(startCtx, Math.min(pos, s.buffer.duration - 0.001));
      this.sources.push(src);
    }
    this.startCtx = startCtx; this.startPos = pos;
    this.schedPos = pos; this.schedCtx = startCtx;
    this.playing = true;
    clearInterval(this.timer);
    this.timer = setInterval(() => this._tick(), 25);
    this._tick();
    this.dispatchEvent(new Event('state'));
  }

  _start(pos, countIn) {
    const c = this.ctx;
    if (c.state === 'suspended') c.resume();
    const now = c.currentTime + 0.08;
    let startCtx = now;
    this.beatQueue = [];
    const pre = pos <= 0.01 ? (+this.leadIn || 0) : 0; // spoken name before the file's first click bar needs this much time
    if (!countIn && pre) startCtx = now + pre;
    if (countIn && this.bpm) {
      const ci = this._countIn(pos, this.countInBars);
      pos = ci.snapPos;
      const lead = ci.downPos - pos; // audio before the downbeat (pickup / intro silence)
      const downCtx = now + Math.max(ci.lead + (this.ciVoiceLead && ci.mid ? (ci.nameLead || ci.bd) : 0), lead + (pos <= 0.01 ? pre : 0)); // + a beat for the spoken section name
      startCtx = downCtx - lead;
      for (const k of ci.clicks) {
        const t = downCtx + k.dt;
        if (t < now - 0.001) continue;
        if (!this.silentCountIn) scheduleClick(c, this.clickOut, t, k.accent, 0.9);
        this.beatQueue.push({ t, beat: k.beat, countIn: true, n: k.n });
      }
    }
    this._launch(startCtx, pos);
  }

  _halt() {
    for (const s of this.sources) { try { s.stop(); } catch {} try { s.disconnect(); } catch {} }
    this.sources = [];
    clearInterval(this.timer); this.timer = null;
    this.playing = false;
    this.beatQueue = [];
  }

  _tick() {
    const c = this.ctx;
    // end of song
    if (!this.loop.on && (c.currentTime - this.startCtx) * (this.rate || 1) + this.startPos >= this.duration) {
      this._halt(); this.pos = 0;
      this.dispatchEvent(new Event('state'));
      this.dispatchEvent(new Event('ended'));
      return;
    }
    if (!this.bpm || !this.tl) return;
    const horizon = c.currentTime + 0.15;
    let guard = 0;
    while (guard++ < 64) {
      const ev = this._nextClick(this.schedPos);
      if (this.loop.on && ev.p >= this.loop.b) {
        this.schedCtx += (this.loop.b - this.schedPos) / (this.rate || 1);
        this.schedPos = this.loop.a;
        if (this.schedCtx > horizon) break;
        continue;
      }
      if (ev.p > this.duration || (this.clickEndPos != null && ev.p >= this.clickEndPos - 1e-6)) break;
      const t = this.schedCtx + (ev.p - this.schedPos) / (this.rate || 1);
      if (t > horizon) break;
      if (ev.p >= 0 && t >= c.currentTime - 0.01) {
        if (this.clickOn) scheduleClick(c, this.clickBus, t, !!(ev.whole && ev.accent), ev.whole ? 1 : 0.7);
        if (ev.whole) this.beatQueue.push({ t, beat: ev.beat, beats: ev.beats });
      }
      this.schedPos = ev.p + 1e-4; this.schedCtx = t + 1e-4;
    }
  }

  // Pop beats whose time has arrived (for visual flash)
  popBeats() {
    const now = this.ctx.currentTime; const out = [];
    while (this.beatQueue.length && this.beatQueue[0].t <= now) out.push(this.beatQueue.shift());
    return out;
  }

  dispose() {
    this.disposed = true;
    this._halt();
    window.removeEventListener('br-routing', this._wire);
    this._unroute.forEach(u => u()); this._unroute = [];
    for (const s of this.stems) { s.buffer = null; try { s.gain.disconnect(); } catch {} }
    this.stems = [];
  }
}

/* ---------------- Standalone metronome ---------------- */
export class Metronome {
  constructor() {
    this.bpm = 120; this.beats = 4; this.sub = 1; this.rate = 1; this.accent = true; this.vol = 0.9;
    this.running = false; this.queue = []; this.timer = null;
  }
  // output bus on context c; rebuilt when the audio engine was restarted (a node of an old context can't be used)
  _bind(c) {
    if (this.out && this.out.context === c) return;
    try { this.out?.disconnect(); } catch {}
    this.out = stereoGain(c); this.out.connect(c.destination); this.out.gain.value = this.vol;
  }
  start() {
    const c = unlockAudio();
    this._bind(c);
    this.out.gain.value = this.vol;
    this.next = c.currentTime + 0.06; this.t0 = this.next; this.step = 0; this.running = true; this.queue = [];
    clearInterval(this.timer); this.timer = setInterval(() => this._tick(), 25); this._tick();
  }
  stop() { this.running = false; clearInterval(this.timer); this.timer = null; this.queue = []; }
  toggle() { this.running ? this.stop() : this.start(); }
  setVol(v) { this.vol = v; if (this.out) this.out.gain.value = v; }
  _tick() {
    if (!this.running) return;
    try {
      const c = getCtx();
      if (this.out?.context !== c) { this._bind(c); this.next = c.currentTime + 0.06; this.step = 0; this.queue = []; } // engine rebuilt: carry on on the new one
      // rate: clicks per song beat (2 = double-time, 0.5 = half-time); sub: subdivision ticks
      const perBeat = this.sub * (this.rate || 1);
      const ts = { beats: this.beats, unit: +this.unit || 4 };
      const dt = beatSec(ts, this.bpm) / perBeat;
      if (!(dt > 0.01) || !(perBeat > 0)) return; // bad tempo: never spin forever
      // timers were paused (screen off, app in background) while the audio clock kept going:
      // skip the missed clicks instead of firing all of them at once
      if (this.next < c.currentTime - 0.05) { const miss = Math.ceil((c.currentTime + 0.03 - this.next) / dt); this.next += miss * dt; this.step += miss; this.queue = []; }
      const comp = isCompound(ts);
      let guard = 0;
      while (this.next < c.currentTime + 0.12 && guard++ < 64) {
        const sb = this.step / perBeat;
        const isBeat = Math.abs(sb - Math.round(sb)) < 1e-6;
        const beatIdx = Math.round(sb) % this.beats;
        if (isBeat) scheduleClick(c, this.out, this.next, this.accent && beatIdx === 0, comp && beatIdx % 3 ? 0.7 : 1);
        else scheduleClick(c, this.out, this.next, false, this.sub === 1 ? 0.75 : 0.35);
        if (isBeat) this.queue.push({ t: this.next, beat: beatIdx });
        this.next += dt;
        this.step++;
      }
      if (this.queue.length > 32) this.queue.splice(0, this.queue.length - 32);
    } catch (e) { console.warn('metronome', e); this.stop(); } // never leave a dead "running" timer behind; ▶ starts it fresh
  }
  popBeats() {
    if (!this.queue.length) return [];
    const now = this.out?.context?.currentTime ?? 0; const out = [];
    while (this.queue.length && this.queue[0].t <= now) out.push(this.queue.shift());
    return out;
  }
}

/* ---------------- click subdivisions ----------------
   rate 1 = every beat · 2 = eighths · 3 = triplets · 0.5 = every 2nd beat · 1/3 = every 3rd beat
   (BPM = quarter notes, as in Logic; 6/8, 12/8: clicks fall on the eighths, ÷3 clicks only the dotted-quarter pulse 1 · 4 · 7 · 10)          */
export const RATES = [[1, '×1'], [2, '×2'], [3, '×3'], [0.5, '÷2'], [1 / 3, '÷3']];
export const rateLabel = (r) => (RATES.find(x => Math.abs(x[0] - r) < 1e-6) || [0, '×1'])[1];
export const parseRate = (v) => { v = String(v); if (v === '1/3') return 1 / 3; const n = +v; return RATES.find(x => Math.abs(x[0] - n) < 1e-3)?.[0] || 1; };
export function nextClickEv(tl, t, rate = 1) {
  let b = nextBeat(tl, t);
  if (rate === 2 || rate === 3) {
    for (let k = rate - 1; k >= 1; k--) { const m = b.t - b.beatDur * k / rate; if (m >= t - 1e-6) return { t: m, whole: false }; }
  }
  const skip = rate < 1 ? Math.round(1 / rate) : 1;
  let g = 0; while (skip > 1 && b.beat % skip !== 0 && g++ < 32) b = nextBeat(tl, b.t + 1e-4);
  return { t: b.t, whole: true, accent: b.accent, beat: b.beat, beats: b.beats, bpm: b.bpm, bar: b.bar };
}

/* ---------------- Song metronome: follows a song's tempo/meter map ---------------- */
export class GridMetronome {
  constructor(song) { this.setSong(song); this.rate = 1; this.scale = 1; this.running = false; this.queue = []; this.vol = 0.9; this.silent = false; }
  setSong(song) { this.tl = buildTimeline(song); }
  // start so that timeline time `fromT` (0 = bar 1 downbeat) is heard at ctx time `atCtx` (default: now)
  start(fromT = 0, atCtx = null) {
    const c = unlockAudio();
    if (this.out && this.out.context !== c) { this._unroute?.(); window.removeEventListener('br-routing', this._wire); this.out = null; } // engine was rebuilt
    if (!this.out) {
      this.out = stereoGain(c);
      this._wire = () => { this._unroute?.(); this._unroute = connectRoute(this.out, routingOn() ? routeFor('click') : '1-2'); };
      this._wire(); window.addEventListener('br-routing', this._wire);
    }
    this.out.gain.value = this.silent ? 0 : this.vol;
    this.t0Ctx = atCtx ?? c.currentTime + 0.06; this.t0 = fromT;
    this.schedT = fromT - 1e-4; this.running = true; this.queue = [];
    clearInterval(this.timer); this.timer = setInterval(() => this._tick(), 25); this._tick();
  }
  stop() { this.running = false; clearInterval(this.timer); this.timer = null; this.queue = []; }
  setVol(v) { this.vol = v; if (this.out) this.out.gain.value = this.silent ? 0 : v; }
  // current timeline time
  now() { return this.t0 + (getCtx().currentTime - this.t0Ctx) * this.scale; }
  setScale(k) { if (this.running) { const t = this.now(); this.t0 = t; this.t0Ctx = getCtx().currentTime; this.schedT = t; } this.scale = k; }
  ctxOf(t) { return this.t0Ctx + (t - this.t0) / this.scale; }
  _next(t) { return nextClickEv(this.tl, t, this.rate); }
  // change subdivision without restarting (keeps Live sync)
  setRate(r) { this.rate = r; if (this.running) { this.schedT = this.now() + 0.13 * this.scale; } }
  _tick() {
    if (!this.running) return;
    const c = getCtx(); let guard = 0;
    if (this.out?.context !== c) { this.stop(); return; } // engine was rebuilt under us: its clock is gone, ▶ restarts on the new one
    try { while (guard++ < 64) {
      const ev = this._next(this.schedT);
      if (this.endT != null && ev.t >= this.endT - 1e-6) break;
      const at = this.ctxOf(ev.t);
      if (at > c.currentTime + 0.12) break;
      if (at >= c.currentTime - 0.01) {
        scheduleClick(c, this.out, at, !!(ev.whole && ev.accent && this.accentOn !== false), ev.whole ? 1 : 0.7);
        if (ev.whole) this.queue.push({ t: at, beat: ev.beat, beats: ev.beats, bpm: ev.bpm, bar: ev.bar });
      }
      this.schedT = ev.t + 1e-4;
    } } catch (e) { console.warn('metronome', e); this.stop(); }
    if (this.queue.length > 64) this.queue.splice(0, this.queue.length - 64);
  }
  popBeats() { if (!this.queue.length) return []; const now = this.out?.context?.currentTime ?? 0; const out = []; while (this.queue.length && this.queue[0].t <= now) out.push(this.queue.shift()); return out; }
}

export class TapTempo {
  constructor(max = 6) { this.taps = []; this.max = max; this.raw = null; }
  reset() { this.taps = []; this.raw = null; }
  get count() { return this.taps.length; }
  tap() {
    const t = performance.now();
    if (this.taps.length && t - this.taps[this.taps.length - 1] > 2000) this.taps = [];
    this.taps.push(t); if (this.taps.length > this.max) this.taps.shift();
    if (this.taps.length < 2) { this.raw = null; return null; }
    // khoảng cách trung bình = (lần cuối − lần đầu) / số khoảng → ít bị lệch bởi 1 nhịp gõ sớm/muộn
    const n = this.taps.length - 1;
    this.raw = 60000 / ((this.taps[n] - this.taps[0]) / n);
    return Math.round(this.raw);
  }
}

// test hook: render through an OfflineAudioContext to verify routing / bit-exactness
export function __setCtx(c) { ctx = c; router = null; _so = null; }

// output device list for pickers: '' = follow the system (Mac sound settings / phone Control Center)
export async function outputDevices() {
  let d = []; try { d = (await navigator.mediaDevices?.enumerateDevices?.() || []).filter(x => x.kind === 'audiooutput' && x.deviceId && x.deviceId !== 'default' && x.deviceId !== 'communications'); } catch {}
  return { list: d, named: d.some(x => x.label), canPick: !!(getCtx().setSinkId) };
}
export async function revealDeviceNames() { try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(x => x.stop()); } catch {} }
