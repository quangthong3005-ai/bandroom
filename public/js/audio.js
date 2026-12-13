// BandRoom audio engine: sample-accurate multi-stem player + click + metronome (Web Audio API)

let ctx = null;
let unlocked = false;

export function getCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    const lowMem = localStorage.getItem('br.lowmem') === '1';
    try {
      ctx = lowMem ? new AC({ sampleRate: 32000, latencyHint: 'interactive' }) : new AC({ latencyHint: 'interactive' });
    } catch {
      ctx = new AC();
    }
    // iOS: play through the silent switch (Safari 17+)
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// Must be called from a user gesture. Also plays a silent <audio> so older iOS routes Web Audio as "playback".
export function unlockAudio() {
  const c = getCtx();
  if (unlocked) return c;
  unlocked = true;
  try {
    const b = c.createBuffer(1, 1, c.sampleRate);
    const s = c.createBufferSource(); s.buffer = b; s.connect(c.destination); s.start(0);
  } catch {}
  try {
    const a = new Audio(silentWavUrl()); a.loop = true; a.volume = 0.01;
    a.setAttribute('playsinline', ''); a.play().catch(() => {});
  } catch {}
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

/* ---------------- Stem player ---------------- */
export class StemPlayer extends EventTarget {
  constructor() {
    super();
    this.ctx = getCtx();
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.clickBus = this.ctx.createGain();
    this.clickBus.connect(this.master);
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

  setSongInfo({ bpm, timeSig, offset }) {
    this.bpm = +bpm || 0;
    this.beats = parseTimeSig(timeSig).beats;
    this.offset = +offset || 0;
  }

  async load(defs, getBuffer, onProgress) {
    let done = 0;
    const results = await Promise.all(defs.map(async (d) => {
      let buffer = null, error = null;
      try {
        const ab = await getBuffer(d.file);
        if (!ab) throw new Error('missing');
        buffer = await this.ctx.decodeAudioData(ab);
      } catch (e) { error = e; }
      done++; onProgress && onProgress(done / defs.length);
      return { d, buffer, error };
    }));
    if (this.disposed) return;
    for (const { d, buffer, error } of results) {
      const gain = this.ctx.createGain();
      gain.connect(this.master);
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
    const beat = this.bpm ? 60 / this.bpm : 0;
    if (countInBars && beat) {
      const ciDur = countInBars * this.beats * beat;
      const downCtx = ctxStart + Math.max(0, this.offset - pos);
      const n = countInBars * this.beats;
      for (let k = 0; k < n; k++) {
        const t = downCtx - ciDur + k * beat;
        if (t < now) continue;
        if (!this.silentCountIn) scheduleClick(c, this.master, t, k % this.beats === 0, 0.9);
        this.beatQueue.push({ t, beat: k % this.beats, countIn: true, n: n - k });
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

  setOutput(on) { this.master.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.02); }

  _launch(startCtx, pos) {
    const c = this.ctx;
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
    const beat = this.bpm ? 60 / this.bpm : 0;
    let startCtx = now;
    this.beatQueue = [];

    if (countIn && beat) {
      const barDur = beat * this.beats;
      if (pos > this.offset) pos = this.offset + Math.floor((pos - this.offset) / barDur + 1e-6) * barDur;
      const downPos = Math.max(pos, this.offset);
      const ciDur = this.countInBars * barDur;
      const lead = downPos - pos; // silence before the first downbeat
      startCtx = now + Math.max(0, ciDur - lead);
      const downCtx = startCtx + lead;
      const n = this.countInBars * this.beats;
      for (let k = 0; k < n; k++) {
        const t = downCtx - ciDur + k * beat;
        if (t < now - 0.001) continue;
        const acc = k % this.beats === 0;
        if (!this.silentCountIn) scheduleClick(c, this.master, t, acc, 0.9);
        this.beatQueue.push({ t, beat: k % this.beats, countIn: true, n: n - k });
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
    if (!this.bpm) return;
    const rate = this.clickRate || 1;
    const beat = 60 / this.bpm / rate;
    const horizon = c.currentTime + 0.15;
    let guard = 0;
    while (guard++ < 64) {
      let idx = Math.ceil((this.schedPos - this.offset) / beat - 1e-6);
      let bp = this.offset + idx * beat;
      if (this.loop.on && bp >= this.loop.b) {
        this.schedCtx += (this.loop.b - this.schedPos) / (this.rate || 1);
        this.schedPos = this.loop.a;
        if (this.schedCtx > horizon) break;
        continue;
      }
      if (bp > this.duration) break;
      const t = this.schedCtx + (bp - this.schedPos) / (this.rate || 1);
      if (t > horizon) break;
      const sb = idx / rate; const whole = Math.abs(sb - Math.round(sb)) < 1e-6;
      const inBar = ((Math.round(sb) % this.beats) + this.beats) % this.beats;
      if (bp >= 0 && t >= c.currentTime - 0.01) {
        if (this.clickOn) scheduleClick(c, this.clickBus, t, whole && inBar === 0, whole ? 1 : 0.7);
        if (whole) this.beatQueue.push({ t, beat: inBar });
      }
      this.schedPos = bp + 1e-4; this.schedCtx = t + 1e-4;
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
    try { this.master.disconnect(); } catch {}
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
  start() {
    const c = unlockAudio();
    this.out = this.out || (() => { const g = c.createGain(); g.connect(c.destination); return g; })();
    this.out.gain.value = this.vol;
    this.next = c.currentTime + 0.06; this.t0 = this.next; this.step = 0; this.running = true; this.queue = [];
    this.timer = setInterval(() => this._tick(), 25); this._tick();
  }
  stop() { this.running = false; clearInterval(this.timer); this.queue = []; }
  toggle() { this.running ? this.stop() : this.start(); }
  setVol(v) { this.vol = v; if (this.out) this.out.gain.value = v; }
  _tick() {
    const c = getCtx();
    while (this.next < c.currentTime + 0.12) {
      // rate: clicks per song beat (2 = double-time, 0.5 = half-time); sub: subdivision ticks
      const perBeat = this.sub * (this.rate || 1);
      const sb = this.step / perBeat;
      const isBeat = Math.abs(sb - Math.round(sb)) < 1e-6;
      const beatIdx = Math.round(sb) % this.beats;
      if (isBeat) scheduleClick(c, this.out, this.next, this.accent && beatIdx === 0, 1);
      else scheduleClick(c, this.out, this.next, false, this.sub === 1 ? 0.75 : 0.35);
      if (isBeat) this.queue.push({ t: this.next, beat: beatIdx });
      this.next += 60 / this.bpm / perBeat;
      this.step++;
    }
  }
  popBeats() {
    const now = getCtx().currentTime; const out = [];
    while (this.queue.length && this.queue[0].t <= now) out.push(this.queue.shift());
    return out;
  }
}

export class TapTempo {
  constructor() { this.taps = []; }
  tap() {
    const t = performance.now();
    if (this.taps.length && t - this.taps[this.taps.length - 1] > 2000) this.taps = [];
    this.taps.push(t); if (this.taps.length > 6) this.taps.shift();
    if (this.taps.length < 2) return null;
    const iv = []; for (let i = 1; i < this.taps.length; i++) iv.push(this.taps[i] - this.taps[i - 1]);
    return Math.round(60000 / (iv.reduce((a, b) => a + b, 0) / iv.length));
  }
}
