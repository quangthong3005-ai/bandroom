// Metronome engine test with a fake Web Audio clock (no browser needed):  node tools/metronome-test.mjs
// 1) the audio engine is rebuilt (iOS frozen/interrupted context → self-heal) while the metronome runs
// 2) timers were paused (screen off / app in background) while the audio clock kept going
let made = 0;
class Node_ { constructor(c) { this.context = c; this.gain = { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} }; this.frequency = { setValueAtTime() {} }; }
  connect(n) { if (n.context && n.context !== this.context) throw new Error('InvalidAccessError: node from another AudioContext'); return n; }
  disconnect() {} start() {} stop() {} }
class FakeCtx {
  constructor() { this.currentTime = 0; this.state = 'running'; this.sampleRate = 48000; this.destination = new Node_(this); this.destination.maxChannelCount = 2; this.oscs = 0; }
  resume() { return Promise.resolve(); } close() { this.state = 'closed'; return Promise.resolve(); }
  createGain() { return new Node_(this); } createOscillator() { this.oscs++; made++; return new Node_(this); }
  createBuffer() { return {}; } createBufferSource() { return new Node_(this); }
}
const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
const listeners = {};
globalThis.window = { AudioContext: FakeCtx, addEventListener: (t, f) => (listeners[t] ||= []).push(f), dispatchEvent: (e) => (listeners[e.type] || []).forEach(f => f(e)) };
globalThis.Audio = class { play() { return Promise.resolve(); } setAttribute() {} };
globalThis.URL.createObjectURL = () => 'blob:x';
const timers = [];
globalThis.setInterval = (f) => { timers.push(f); return timers.length; };
globalThis.clearInterval = (id) => { if (id) timers[id - 1] = null; };
globalThis.setTimeout = () => 0; // self-heal check is driven by hand below
const tickAll = () => timers.forEach(f => f && f());

const { Metronome, getCtx } = await import('../public/js/audio.js');
let fail = 0; const check = (name, cond, extra = '') => { console.log((cond ? 'OK   ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); if (!cond) fail++; };
const run = (f) => { try { f(); return null; } catch (e) { return e; } };

// 1) context rebuilt while running
{
  const m = new Metronome(); m.bpm = 120;
  m.start(); const c1 = getCtx();
  for (let i = 0; i < 20; i++) { c1.currentTime += 0.025; tickAll(); }
  check('clicks on first context', c1.oscs > 0, `(${c1.oscs})`);
  c1.close(); // what checkAudioAlive() does when the clock is frozen
  const errTick = run(tickAll);
  const c2 = getCtx();
  check('no error after the audio engine is rebuilt', !errTick, errTick ? String(errTick.message) : '');
  m.stop();
  const errStart = run(() => m.start());
  check('▶ again works on the new context', !errStart, errStart ? String(errStart.message) : '');
  const before = c2.oscs; for (let i = 0; i < 20; i++) { c2.currentTime += 0.025; run(tickAll); }
  check('clicks on the new context', c2.oscs > before, `(${c2.oscs - before})`);
  m.stop();
}
// 2) background: timers paused for 5 minutes, audio clock kept running
{
  const m = new Metronome(); m.bpm = 200; m.sub = 4; m.start(); const c = getCtx();
  for (let i = 0; i < 4; i++) { c.currentTime += 0.025; tickAll(); }
  const before = c.oscs; c.currentTime += 300; run(tickAll);
  const burst = c.oscs - before;
  check('no burst of missed clicks after coming back', burst <= 8, `(${burst} clicks scheduled at once)`);
  const q = m.popBeats().length; check('beat queue small', q <= 4, `(${q})`);
  m.stop();
}
// 3) bad tempo never hangs the page
{
  const m = new Metronome(); m.bpm = 0; const e = run(() => m.start());
  check('BPM 0 does not hang', !e); m.stop();
}
console.log(fail ? `\n${fail} failed` : '\nall passed'); process.exit(fail ? 1 : 0);
