// Spoken count ("Intro… 1 . 2 . 1 2 3 4") from the chord chart — same rules as Adam's count_gen.py, run in the browser.
//   Normal section : [Name] one beat before 1 │ 1 2 3 4 │ ↓ section
//   Count-in       : [Name] │ 1 . 2 . │ 1 2 3 4 │ ↓     (first section + every Intro)
//   Two-word names : half a beat each, still inside that one beat
//   No room        : name on beat 1 of the count bar, then "2 3 4"
import { buildTimeline, barAt } from './theory.js';
import { getCtx, stereoGain, connectRoute, routeFor, routingOn } from './audio.js';

const CUE_NAMES = ['1', '2', '3', '4', '5', '6', '7', '8', 'All In', 'Bass Solo', 'Break', 'Bridge', 'Build', 'Chorus', 'Drums Solo', 'Ending', 'Full Band', 'Guitar Solo',
  'Instrumental', 'Interlude', 'Intro', 'Key Change', 'Keys Solo', 'Last Time', 'Outro', 'Post Chorus', 'Pre Chorus', 'Pre', 'Repeat', 'Sax Solo', 'Solo', 'Stop', 'Tag', 'Tutti', 'Vamp', 'Verse'];
const NUM = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', mot: '1', hai: '2', ba: '3', bon: '4', nam: '5', sau: '6', bay: '7', tam: '8' };
const SYN = { prechorus: 'prechorus', pre_chorus: 'prechorus', pre: 'pre', post: 'post', postchorus: 'postchorus', chorus: 'chorus', hook: 'chorus', diep_khuc: 'chorus', dk: 'chorus',
  verse: 'verse', phien_khuc: 'verse', pk: 'verse', intro: 'intro', mo_dau: 'intro', dao_dau: 'intro', outro: 'outro', coda: 'outro', ending: 'outro', ket: 'outro', ket_thuc: 'outro', end: 'end', bridge: 'bridge', cau: 'bridge', cau_noi: 'bridge',
  inst: 'instrumental', instrumental: 'instrumental', interlude: 'interlude', gian_tau: 'interlude', giantau: 'interlude', full_band: 'full_band', fullband: 'full_band', solo: 'solo',
  break: 'break', tag: 'tag', vamp: 'vamp', tutti: 'tutti', all_in: 'all_in', allin: 'all_in', stop: 'stop', build: 'build', key_change: 'key_change', last_time: 'last_time', repeat: 'repeat' };
const INST = { guitar: 'guitar', gtr: 'guitar', keys: 'keys', piano: 'keys', bass: 'bass', drum: 'drums', drums: 'drums', sax: 'sax', violin: 'violin' };
const TWO = { prechorus: ['pre', 'chorus'], postchorus: ['post', 'chorus'], all_in: ['all', 'in'], last_time: ['last', 'time'] };
const ALT = { instrumental: ['inst', 'interlude', 'solo'], interlude: ['instrumental', 'inst'], postchorus: ['chorus'], tag: ['outro'], end: ['ending', 'outro'] };

const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
export function guess(name) {
  let s = slug(name).replace(/^(cue|guide|vox|voice)_/, '').replace(/^\d{2,3}_/, '');
  if (NUM[s]) return NUM[s];
  if (/^[1-8]$/.test(s)) return s;
  const t = s.split('_');
  const inst = t.map(x => INST[x]).find(Boolean);
  if (t.includes('solo') && inst) return inst + '_solo';
  if (inst && t.length === 1) return inst;
  const num = t.find(x => /^[1-9]$/.test(x));
  const rest = t.filter(x => x !== num).join('_');
  const base = SYN[rest] || t.map(x => SYN[x]).find(Boolean);
  if (!base) return null;
  return num ? base + '_' + num : base;
}
const CUE_KEY = Object.fromEntries(CUE_NAMES.map(n => [guess(n), n]));
// cue key (file) for a spoken word — note the two-word cues already exist as one file ("Pre Chorus")
function wordsFor(text) {
  const k = guess(text);
  if (!k) return { words: [], note: `không nhận ra tên đoạn “${text}” → chỉ đếm số` };
  const b = k.replace(/_[1-9]$/, '');
  if (CUE_KEY[b]) return { words: [b] };
  if (TWO[b] && TWO[b].every(w => CUE_KEY[w])) return { words: TWO[b] };
  for (const a of ALT[b] || []) if (CUE_KEY[a]) return { words: [a], note: `“${text}” đọc là “${CUE_KEY[a]}”` };
  if (b.endsWith('_solo') && CUE_KEY.solo) return { words: ['solo'], note: `“${text}” đọc là “Solo”` };
  return { words: [], note: `chưa có giọng đọc cho “${text}” → chỉ đếm số` };
}

/* ---- cue samples: decoded once per context, aligned on the point where the word is heard (10 ms RMS reaches 50 %), 10 ms early ---- */
const BASE = new URL('../cues/', import.meta.url).href;
const cache = new Map();
async function loadCue(c, key) {
  const name = CUE_KEY[key] || key; const id = c.sampleRate + '|' + name;
  if (!cache.has(id)) cache.set(id, (async () => {
    const r = await fetch(BASE + encodeURIComponent(name) + '.wav'); if (!r.ok) return null;
    const buf = await c.decodeAudioData(await r.arrayBuffer());
    const d = buf.getChannelData(0); const w = Math.max(1, Math.round(0.01 * buf.sampleRate)); let acc = 0, peak = 0; const env = new Float32Array(d.length);
    for (let i = 0; i < d.length; i++) { acc += d[i] * d[i]; if (i >= w) acc -= d[i - w] * d[i - w]; env[i] = Math.sqrt(Math.max(0, acc) / w); if (env[i] > peak) peak = env[i]; }
    let pc = 0; while (pc < env.length && env[pc] < 0.5 * peak) pc++;
    return { buf, pc: Math.max(0, pc - w / 2) / buf.sampleRate + 0.010 };
  })());
  return cache.get(id);
}
export async function loadCues(c, keys) { const out = {}; await Promise.all([...new Set(keys)].map(async k => { out[k] = await loadCue(c, k); })); return out; }

// play one cue so that its heard onset lands on ctx time `at`, cut to `slot` seconds
function playCue(c, dest, cue, at, slot, kind) {
  if (!cue) { if (kind === 'num') { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = 1500; g.gain.setValueAtTime(0.7, at); g.gain.exponentialRampToValueAtTime(0.001, at + 0.06); o.connect(g); g.connect(dest); o.start(at); o.stop(at + 0.07); return o; } return null; }
  const src = c.createBufferSource(); src.buffer = cue.buf; const g = c.createGain();
  let len = cue.buf.duration, rate = 1; const room = slot + cue.pc;
  if (len > room && kind === 'word' && len < 2.2 * room) rate = Math.min(1.6, len / room); // squeeze a long word a little (pitch rises slightly)
  const play = Math.min(len / rate, room);
  const t0 = at - cue.pc / rate;
  src.playbackRate.value = rate;
  g.gain.setValueAtTime(1, Math.max(0, t0)); g.gain.setValueAtTime(1, Math.max(0, t0 + play - 0.008)); g.gain.linearRampToValueAtTime(0, Math.max(0, t0 + play));
  src.connect(g); g.connect(dest);
  if (t0 >= 0) src.start(t0, 0, play * rate + 0.01); else src.start(0, -t0 * rate, Math.max(0.01, (play + t0) * rate));
  return src;
}

/* ---- plan: cue list for a song (times in seconds of the backing file: bar 1 = song.offset) ---- */
export function planSong(song, { countBars = 1, leadBeats = 1, halfBar = true } = {}) {
  const tl = buildTimeline(song); const off = +song.offset || 0;
  if (tl.noTempo || !tl.sections.length) throw new Error('Bài cần chord chart chia đoạn + BPM để tạo Count');
  const cues = [], rows = [], warns = [];
  tl.sections.forEach((S, i) => {
    const name = (S.name || '').trim(); if (!name) return;
    const T = off + S.t;
    const pb = barAt(tl, S.t - 1e-6); const n = Math.round(pb.full), bt = pb.beatDur, bl = n * bt;
    const { words, note } = wordsFor(name);
    const row = { bar: S.startBar, name, words: words.map(w => CUE_KEY[w] || w), countin: false, note: note || '' };
    rows.push(row); if (note) warns.push(note);
    let ci = i === 0 || guess(name)?.startsWith('intro');
    let pre = countBars + (ci && halfBar ? 1 : 0), squeeze = false;
    const lead = words.length ? leadBeats * bt : 0;
    const pr = i === 0 ? Math.round(+song.preroll || 0) : 0;
    if (pr > 0) {
      // the click bar(s) already in the backing ARE the count: name one beat before them, then 1 2 3 4 (two bars → "1 . 2 . | 1 2 3 4"); the name may fall before the file starts — the app plays it, the player waits that beat
      pre = pr; ci = pr >= 2 && halfBar;
      row.note = `${row.words.join(' ') || 'tên đoạn'} 1 phách trước ô click có sẵn, rồi đếm ${ci ? '“1 . 2 .” + ' : ''}1 2 3 4 trong ${pr} ô click`;
    } else if (T - pre * bl - lead < -1e-4) {
      if (ci && T - countBars * bl - lead >= -1e-4) { pre = countBars; ci = false; row.note += (row.note ? '; ' : '') + 'thiếu chỗ cho “1 . 2 .” → chỉ đếm 1 ô'; }
      else if (T - countBars * bl >= -1e-4) { pre = countBars; ci = false; squeeze = true; if (i === 0 && +song.preroll > 0) row.note = `đếm trong ${+song.preroll} ô click có sẵn trước intro: “${row.words.join(' ') || 1}” 2 3 4`; else { const m = `${name} (ô ${S.startBar}): thiếu chỗ → đọc tên ở phách 1 rồi đếm 2 3 4. Muốn đủ count-in hãy để thêm khoảng trống đầu backing (tăng “Ô 1 bắt đầu lúc”).`; row.note = m; warns.push(m); } }
      else { const m = `${name} (ô ${S.startBar}): không đủ chỗ để đếm trước — đầu file backing quá ngắn`; row.note = m; warns.push(m); return; }
    }
    row.countin = ci;
    const start = T - pre * bl;
    for (let b = 0; b < pre; b++) {
      const b0 = start + b * bl;
      let nums = ci && halfBar && b === 0 && n % 2 === 0 && n >= 4 ? [[0, '1'], [n / 2, '2']] : Array.from({ length: n }, (_, k) => [k, String(k + 1)]);
      if (squeeze && b === 0) nums = nums.slice(1);
      for (const [k, key] of nums) cues.push({ t: b0 + k * bt, key, slot: bt, kind: 'num' });
    }
    if (words.length) {
      const w0 = squeeze ? start : start - lead; const sl = (squeeze ? bt : lead) / words.length;
      words.forEach((w, j) => cues.push({ t: w0 + j * sl, key: w, slot: sl, kind: 'word' }));
    }
  });
  cues.sort((a, b) => a.t - b.t);
  for (let k = 0; k + 1 < cues.length; k++) cues[k].slot = Math.max(0.02, Math.min(cues[k].slot, cues[k + 1].t - cues[k].t - 0.06));
  return { cues, rows, warns: [...new Set(warns)], end: off + tl.end, before: Math.max(0, -(cues[0]?.t ?? 0)) };
}

/* ---- render a Count file (mono, 48 kHz) ---- */
export async function renderSongCount(song, opts = {}) {
  const plan = planSong(song, opts);
  const SR = 48000; const len = Math.max(opts.length || 0, plan.end + 1, (plan.cues.at(-1)?.t || 0) + 1.5);
  const c = new OfflineAudioContext(1, Math.ceil(len * SR), SR);
  const lib = await loadCues(c, plan.cues.map(x => x.key));
  const bus = c.createGain(); bus.connect(c.destination);
  for (const q of plan.cues) playCue(c, bus, lib[q.key], q.t, q.slot, q.kind);
  const out = await c.startRendering(); const d = out.getChannelData(0);
  let pk = 0; for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i]));
  if (pk > 0.89) { const k = 0.89 / pk; for (let i = 0; i < d.length; i++) d[i] *= k; }
  return { ...plan, samples: d, sampleRate: SR, duration: len };
}
export function wav24(samples, sr) {
  const n = samples.length, buf = new ArrayBuffer(44 + n * 3), v = new DataView(buf); let p = 0;
  const s = (x) => { for (const ch of x) v.setUint8(p++, ch.charCodeAt(0)); }, u32 = (x) => { v.setUint32(p, x, true); p += 4; }, u16 = (x) => { v.setUint16(p, x, true); p += 2; };
  s('RIFF'); u32(36 + n * 3); s('WAVE'); s('fmt '); u32(16); u16(1); u16(1); u32(sr); u32(sr * 3); u16(3); u16(24); s('data'); u32(n * 3);
  for (let i = 0; i < n; i++) { let x = Math.max(-1, Math.min(1, samples[i])); x = Math.round(x < 0 ? x * 0x800000 : x * 0x7FFFFF); v.setUint8(p++, x & 255); v.setUint8(p++, (x >> 8) & 255); v.setUint8(p++, (x >> 16) & 255); }
  return new Blob([buf], { type: 'audio/wav' });
}

/* ---- live: speak the count over a setlist break / count-in segment (numbers only: "1 . 2 . 1 2 3 4" in the last two bars) ---- */
export async function speakBreak(c, dest, tl, ctxOf, { bars = 2, skipLast = false } = {}) {
  const B = tl.bars; if (!B.length) return;
  const last = B.slice(-Math.min(bars, B.length));
  const cues = [];
  last.forEach((b, j) => {
    const n = Math.round(b.full); const half = last.length > 1 && j === 0 && n % 2 === 0 && n >= 4;
    const nums = half ? [[0, '1'], [n / 2, '2']] : Array.from({ length: n }, (_, k) => [k, String(k + 1)]);
    for (const [k, key] of nums) cues.push({ t: b.t + k * b.beatDur, key, slot: b.beatDur * (half ? n / 2 : 1) });
  });
  if (skipLast) cues.pop(); // next song's own Count says its section name on that beat, right before its click bar
  const lib = await loadCues(c, cues.map(x => x.key));
  const now = c.currentTime;
  for (const q of cues) { const at = ctxOf(q.t); if (at > now + 0.02) playCue(c, dest, lib[q.key], at, Math.min(q.slot, 0.9), 'num'); }
}

/* ---- live Count track generated by the app: follows any clock (backing, metronome, live) — tick(t, scale, running, countTo) every frame ---- */
export class CountVoice {
  constructor(song) {
    const c = getCtx(); this.c = c;
    this.out = stereoGain(c); this.vol = 0.9; this.out.gain.value = this.vol;
    this._wire = () => { this._un?.(); this._un = connectRoute(this.out, routingOn() ? routeFor('count') : '1-2'); };
    this._wire(); window.addEventListener('br-routing', this._wire);
    this.live = []; this.schedT = null; this.lib = {};
    this.setSong(song);
  }
  setSong(song) {
    this.song = song; this.tl = buildTimeline(song); const off = +song.offset || 0;
    try { const pl = planSong(song); this.cues = pl.cues.map(q => ({ ...q, t: q.t - off })); this.leadIn = pl.before ? pl.before + 0.06 : 0; } catch { this.cues = []; this.leadIn = 0; }
    this.ok = this.cues.length > 0;
    const keys = [...this.cues.map(q => q.key), '1', '2', '3', '4', '5', '6', '7', '8', ...this.tl.sections.flatMap(S => wordsFor(S.name || '').words)];
    this.ready = loadCues(this.c, keys).then(l => { this.lib = l; }).catch(() => {});
    this.schedT = null; this.ci = null;
  }
  setVol(v) { this.vol = v; this.out.gain.setTargetAtTime(v, this.c.currentTime, 0.015); }
  // spoken count-in into a chosen bar (practice from the middle): name + numbers over the count-in bars
  _countIn(from, to) {
    const tl = this.tl; const S = tl.sections.find(x => Math.abs(x.t - to) < 1e-3); const out = [];
    const b = barAt(tl, to - 1e-6); const n = Math.round(b.full), bt = b.beatDur, bl = n * bt;
    const bars = Math.max(1, Math.round((to - from) / bl)); const words = S ? wordsFor(S.name || '').words : [];
    const two = bars >= 2 && n % 2 === 0 && n >= 4; const start = to - (two ? 2 : 1) * bl;
    if (two) { out.push({ t: start, key: '1', slot: bl / 2 }, { t: start + bl / 2, key: '2', slot: bl / 2 }); }
    const last = to - bl;
    const lead = words.length && (two ? start - bt >= from - 1e-3 : false);
    for (let k = 0; k < n; k++) { if (k === 0 && words.length && !lead) continue; out.push({ t: last + k * bt, key: String(k + 1), slot: bt }); }
    if (words.length) { const w0 = lead ? start - bt : last; const sl = bt / words.length; words.forEach((w, j) => out.push({ t: w0 + j * sl, key: w, slot: sl, kind: 'word' })); }
    return out.sort((a, b) => a.t - b.t);
  }
  tick(t, scale = 1, running = true, countTo = null) {
    const c = this.c;
    if (!running || t == null || !this.ok) { if (this.schedT != null) this.cut(); this.ci = null; return; }
    const first = this.tl.pickup ? this.tl.pickup.t : 0;
    if (countTo != null && countTo > first + 0.01 && t < countTo - 1e-3) { if (!this.ci || Math.abs(this.ci.to - countTo) > 1e-3) this.ci = { to: countTo, cues: this._countIn(t, countTo) }; }
    else if (this.ci && t >= this.ci.to) { /* keep until passed */ } else this.ci = null;
    if (this.schedT == null || t < this.schedT - 0.3 || t > this.schedT + 0.6) { if (this.schedT != null) this.cut(); this.schedT = t - 0.01; }
    const until = t + 0.25 * scale; const now = c.currentTime;
    const play = (q) => { const at = now + (q.t - t) / scale; if (at < now - 0.01) return; this.live.push(playCue(c, this.out, this.lib[q.key], Math.max(now, at), q.slot / scale, q.kind || (/^\d$/.test(q.key) ? 'num' : 'word'))); };
    for (const q of this.cues) { if (q.t < this.schedT) continue; if (q.t >= until) break; if (this.ci && q.t < this.ci.to - 1e-3) continue; play(q); }
    if (this.ci) for (const q of this.ci.cues) if (q.t >= this.schedT && q.t < until) play(q);
    this.schedT = until;
    if (this.live.length > 120) this.live = this.live.slice(-60);
  }
  cut() { for (const s of this.live) try { s?.stop(); } catch {} this.live = []; this.schedT = null; }
  dispose() { this.cut(); window.removeEventListener('br-routing', this._wire); this._un?.(); }
}
// for the score editor: cues of a song in timeline seconds (bar 1 = 0)
export function songCueTimes(song) { const off = +song.offset || 0; try { return planSong(song).cues.map(q => ({ ...q, t: q.t - off })); } catch { return []; } }
export { playCue };
