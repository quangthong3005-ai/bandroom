// Spoken count ("Intro… 1 . 2 . 1 2 3 4") from the chord chart — same rules as Adam's count_gen.py, run in the browser.
//   Normal section : [Name] one beat before 1 │ 1 2 3 4 │ ↓ section
//   Count-in       : [Name] │ 1 . 2 . │ 1 2 3 4 │ ↓     (first section + every Intro)
//   Two-word names : half a beat each, still inside that one beat
//   No room        : name on beat 1 of the count bar, then "2 3 4"
import { buildTimeline, barAt, isCompound } from './theory.js';
// counting pulse of a bar: compound meters (6/8, 9/8, 12/8) are counted on the dotted quarter (12/8 = 1 2 3 4)
// compound meters (6/8, 12/8): the count is "1 . . 2 . . 1 2 3 1 2 3" — big beats first, then the last 6 eighths
// spelled out up to the downbeat (6/8: two bars, 12/8: one bar). Earlier bars count their big beats.
const compoundNums = (b, bars, start) => {
  const E = b.beatDur, n8 = Math.round(b.full), total = bars * n8, out = [];
  for (let k = 0; k < total; k++) {
    if (k >= total - 6) out.push({ t: start + k * E, key: String((k - (total - 6)) % 3 + 1), slot: E, kind: 'num' });
    else if (k % 3 === 0) out.push({ t: start + k * E, key: String((k % n8) / 3 + 1), slot: 3 * E, kind: 'num' });
  }
  return out;
};
const pulse = (b) => { const n = Math.round(b.full); const g = isCompound({ beats: n, unit: b.unit }) ? 3 : 1; return { n: n / g, bt: b.beatDur * g }; };
import { getCtx, stereoGain, connectRoute, routeFor, routingOn } from './audio.js';

const CUE_NAMES = ['1', '2', '3', '4', '5', '6', '7', '8', 'A Cappella', 'Again', 'All In', 'Bass', 'Break', 'Breakdown', 'Bridge', 'Build', 'Chant', 'Chorus', 'Coda', 'Double Time', 'Down', 'Drop', 'Drums',
  'Ending', 'Fade Out', 'Fill', 'Full Band', 'Groove', 'Guitar', 'Half Time', 'Hit', 'Hook', 'Horns', 'Instrumental', 'Interlude', 'Intro', 'Key Change', 'Keyboard', 'Last Time', 'Medley', 'Modulation',
  'Outro', 'Percussion', 'Piano', 'Post Chorus', 'Pre Chorus', 'Pre Hook', 'Pre', 'Rap', 'Refrain', 'Repeat', 'Riff', 'Sax', 'Solo', 'Stop', 'Strings', 'Synth', 'Tag', 'Theme', 'Trumpet', 'Turnaround', 'Tutti', 'Vamp', 'Verse', 'Violin', 'Vocal'];
export const CUE_LIST = CUE_NAMES.filter(n => !/^\d$/.test(n));
const NUM = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', mot: '1', hai: '2', ba: '3', bon: '4', nam: '5', sau: '6', bay: '7', tam: '8' };
const SYN = { prechorus: 'prechorus', pre_chorus: 'prechorus', pre: 'pre', post: 'post', postchorus: 'postchorus', chorus: 'chorus', hook: 'hook', pre_hook: 'pre_hook', prehook: 'pre_hook', diep_khuc: 'chorus', dk: 'chorus',
  verse: 'verse', phien_khuc: 'verse', pk: 'verse', intro: 'intro', mo_dau: 'intro', dao_dau: 'intro', outro: 'outro', coda: 'coda', ending: 'outro', ket: 'outro', ket_thuc: 'outro', end: 'end', bridge: 'bridge', cau: 'bridge', cau_noi: 'bridge',
  inst: 'instrumental', instrumental: 'instrumental', interlude: 'interlude', gian_tau: 'interlude', giantau: 'interlude', full_band: 'full_band', fullband: 'full_band', solo: 'solo',
  break: 'break', tag: 'tag', vamp: 'vamp', tutti: 'tutti', all_in: 'all_in', allin: 'all_in', stop: 'stop', build: 'build', key_change: 'key_change', last_time: 'last_time', repeat: 'repeat', rap: 'rap', drop: 'drop', breakdown: 'breakdown', refrain: 'refrain', theme: 'theme', fill: 'fill', groove: 'groove', riff: 'riff', turnaround: 'turnaround',
  fade: 'fade_out', fade_out: 'fade_out', fadeout: 'fade_out', vocal: 'vocal', vocals: 'vocal', a_cappella: 'a_cappella', acapella: 'a_cappella', a_capella: 'a_cappella', hit: 'hit', hits: 'hit', again: 'again', down: 'down',
  half_time: 'half_time', halftime: 'half_time', double_time: 'double_time', doubletime: 'double_time', modulation: 'modulation', medley: 'medley', chant: 'chant', ngam: 'instrumental', dao: 'intro', lap_lai: 'repeat' };
const INST = { guitar: 'guitar', gtr: 'guitar', guita: 'guitar', keys: 'keyboard', key: 'keyboard', keyboard: 'keyboard', keyboards: 'keyboard', kb: 'keyboard', piano: 'piano', pno: 'piano', organ: 'keyboard', synth: 'synth', strings: 'strings', horn: 'horns', horns: 'horns', brass: 'horns', trumpet: 'trumpet', percussion: 'percussion', perc: 'percussion', bass: 'bass', drum: 'drums', drums: 'drums', sax: 'sax', violin: 'violin' };
const TWO = { prechorus: ['pre', 'chorus'], postchorus: ['post', 'chorus'], all_in: ['all', 'in'], last_time: ['last', 'time'] };
const ALT = { instrumental: ['inst', 'interlude', 'solo'], interlude: ['instrumental', 'inst'], postchorus: ['chorus'], tag: ['outro'], end: ['ending', 'outro'] };

// typo-tolerant: "Brigde" → bridge, "Outtro" → outro, "Chrous" → chorus (Damerau–Levenshtein ≤ 1, or ≤ 2 for long words)
function dist(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
function fix(tok, dict) {
  if (dict[tok] || tok.length < 4) return tok;
  let best = null, bd = 9; for (const k of Object.keys(dict)) { if (k.includes('_')) continue; const x = dist(tok, k); if (x < bd) { bd = x; best = k; } }
  return bd <= (tok.length >= 7 ? 2 : 1) ? best : tok;
}
const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
export function guess(name) {
  let s = slug(name).replace(/^(cue|guide|vox|voice)_/, '').replace(/^\d{2,3}_/, '');
  if (NUM[s]) return NUM[s];
  if (/^[1-8]$/.test(s)) return s;
  const t = s.split('_').map(x => INST[x] ? x : fix(fix(x, SYN), INST));
  s = t.join('_');
  const inst = t.map(x => INST[x]).find(Boolean);
  if (t.includes('solo') && inst) return inst; // "Guitar solo" → say "Guitar"
  if (inst && t.length === 1) return inst;
  const num = t.find(x => /^[1-9]$/.test(x));
  const rest = t.filter(x => x !== num).join('_');
  const base = SYN[rest] || t.map(x => SYN[x]).find(Boolean);
  if (!base) return null;
  return num ? base + '_' + num : base;
}
const CUE_KEY = Object.fromEntries(CUE_NAMES.map(n => [guess(n), n]));
// cue key (file) for a spoken word — note the two-word cues already exist as one file ("Pre Chorus")
function wordsFor(text, say) {
  if (say) { const k0 = guess(say); if (k0 && CUE_KEY[k0]) return { words: [k0] }; }
  const k = guess(text);
  if (!k) return { words: [], note: `chưa có giọng đọc cho “${text}” → chọn “Đọc là” bên cạnh, hoặc đặt lại tên đoạn` };
  const b = k.replace(/_[1-9]$/, '');
  if (CUE_KEY[b]) return { words: [b] };
  if (TWO[b] && TWO[b].every(w => CUE_KEY[w])) return { words: TWO[b] };
  for (const a of ALT[b] || []) if (CUE_KEY[a]) return { words: [a], note: `“${text}” đọc là “${CUE_KEY[a]}”` };
  return { words: [], note: `chưa có giọng đọc cho “${text}” → chỉ đếm số` };
}

/* ---- cue samples: decoded once per context. Every file has its heard onset (P-center) exactly at cues.json "pc"
   seconds, so all words land on the beat the same way; each word also has a shorter take in cues/short/ for fast beats ---- */
const BASE = new URL('../cues/', import.meta.url).href;
const cache = new Map();
let manifest = null;
const getManifest = () => (manifest ??= fetch(BASE + 'cues.json').then(r => (r.ok ? r.json() : null)).catch(() => null));
async function loadOne(c, file) {
  const id = c.sampleRate + '|' + file;
  if (!cache.has(id)) cache.set(id, (async () => {
    const r = await fetch(BASE + file.split('/').map(encodeURIComponent).join('/') + '.wav'); if (!r.ok) return null;
    const buf = await c.decodeAudioData(await r.arrayBuffer()); const m = await getManifest();
    if (m?.pc) return { buf, pc: m.pc };
    const d = buf.getChannelData(0); const w = Math.max(1, Math.round(0.01 * buf.sampleRate)); let acc = 0, peak = 0; const env = new Float32Array(d.length);
    for (let i = 0; i < d.length; i++) { acc += d[i] * d[i]; if (i >= w) acc -= d[i - w] * d[i - w]; env[i] = Math.sqrt(Math.max(0, acc) / w); if (env[i] > peak) peak = env[i]; }
    let pc = 0; while (pc < env.length && env[pc] < 0.5 * peak) pc++;
    return { buf, pc: Math.max(0, pc - w / 2) / buf.sampleRate + 0.010 };
  })());
  return cache.get(id);
}
async function loadCue(c, key) {
  const name = CUE_KEY[key] || key; const [cue, short] = await Promise.all([loadOne(c, name), loadOne(c, 'short/' + name)]);
  return cue ? { ...cue, short } : short;
}
export async function loadCues(c, keys) { const out = {}; await Promise.all([...new Set(keys)].map(async k => { out[k] = await loadCue(c, k); })); return out; }

// play one cue so that its heard onset lands exactly on ctx time `at`, sounding at most `slot` seconds
function playCue(c, dest, cue, at, slot, kind) {
  if (!cue) { if (kind === 'num') { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = 1500; g.gain.setValueAtTime(0.7, at); g.gain.exponentialRampToValueAtTime(0.001, at + 0.06); o.connect(g); g.connect(dest); o.start(at); o.stop(at + 0.07); return o; } return null; }
  // fast beats use the shorter take (same voice and pitch, never sped up), so the word is whole instead of chopped
  const body = (q) => q.buf.duration - q.pc;
  if (cue.short && body(cue) > slot + 0.02) cue = cue.short;
  const src = c.createBufferSource(); src.buffer = cue.buf; const g = c.createGain();
  const len = cue.buf.duration; let t0 = at - cue.pc, play = len;
  if (kind === 'word') { const end = at + slot - 0.02; if (t0 + len > end) t0 = Math.max(at - cue.pc - slot, end - len); }
  else play = Math.min(len, cue.pc + Math.max(0.1, slot - 0.015));
  const rel = play < len - 1e-3 ? 0.025 : 0.004; // cut short: a smooth 25 ms release, never a click
  g.gain.setValueAtTime(1, Math.max(0, t0)); g.gain.setValueAtTime(1, Math.max(0, t0 + play - rel)); g.gain.linearRampToValueAtTime(0, Math.max(0, t0 + play));
  src.connect(g); g.connect(dest);
  if (t0 >= 0) src.start(t0, 0, play + 0.01); else src.start(0, -t0, Math.max(0.01, play + t0));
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
    const pb = barAt(tl, S.t - 1e-6); const { n, bt } = pulse(pb), bl = n * bt;
    const { words, note } = wordsFor(name, song.chart?.sections?.[i]?.say);
    const row = { bar: S.startBar, name, si: i, words: words.map(w => CUE_KEY[w] || w), countin: false, note: note || '' };
    rows.push(row); if (note) warns.push(note);
    let ci = i === 0 || guess(name)?.startsWith('intro');
    let pre = countBars + (ci && halfBar ? 1 : 0); const squeeze = false;
    // 6/8: the count needs two bars (1 . . 2 . . | 1 2 3 1 2 3) when the section before is long enough
    if (Math.round(pb.full) === 6 && isCompound({ beats: 6, unit: pb.unit }) && pre < 2 && (i === 0 || S.t - 2 * bl - (words.length ? leadBeats * bt : 0) >= tl.sections[i - 1].t - 1e-6)) pre = 2;
    const lead = words.length ? leadBeats * bt : 0;
    const pr = i === 0 ? Math.round(+song.preroll || 0) : 0;
    if (pr > 0) { pre = pr; ci = pr >= 2 && halfBar; if (!note) row.note = `“${row.words.join(' ')}” 1 phách trước ô click có sẵn, rồi 1 2 3 4`; }
    else if (T - pre * bl - lead < -1e-4 && !note) row.note = 'đầu file chưa đủ chỗ → app tự chờ trước khi phát backing';
    row.countin = ci;
    const start = T - pre * bl;
    if (isCompound({ beats: Math.round(pb.full), unit: pb.unit })) cues.push(...compoundNums(pb, pre, start));
    else for (let b = 0; b < pre; b++) {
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
export async function speakBreak(c, dest, tl, ctxOf, { bars = 2, next = null } = {}) {
  const B = tl.bars; if (!B.length) return;
  if (next && +next.preroll > 0 && next.chart?.sections?.length) return; // the next song's click bar is its count — its own Count says the name a beat before
  const ntl = next?.chart?.sections?.length ? buildTimeline(next) : null; const S0 = ntl?.sections?.[0];
  const words = S0 ? wordsFor(S0.name || '', next.chart.sections[0]?.say).words : [];
  let use = Math.min(bars, B.length);
  // the name needs one beat before the first counted bar; give up the "1 . 2 ." bar if that is what makes room
  if (words.length && use === B.length && use > 1) use--;
  const last = B.slice(-use);
  const cues = [];
  if (last.length && isCompound({ beats: Math.round(last[0].full), unit: last[0].unit })) cues.push(...compoundNums(last[0], last.length, last[0].t));
  else last.forEach((b, j) => {
    const { n, bt } = pulse(b); const half = last.length > 1 && j === 0 && n % 2 === 0 && n >= 4;
    const nums = half ? [[0, '1'], [n / 2, '2']] : Array.from({ length: n }, (_, k) => [k, String(k + 1)]);
    for (const [k, key] of nums) cues.push({ t: b.t + k * bt, key, slot: bt * (half ? n / 2 : 1) });
  });
  if (words.length && B.length > use) { const bt = pulse(last[0]).bt, sl = bt / words.length; words.forEach((w, j) => cues.push({ t: last[0].t - bt + j * sl, key: w, slot: sl, kind: 'word' })); }
  const lib = await loadCues(c, cues.map(x => x.key));
  const now = c.currentTime;
  for (const q of cues) { const at = ctxOf(q.t); if (at > now + 0.02) playCue(c, dest, lib[q.key], at, Math.min(q.slot, 0.9), q.kind || 'num'); }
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
    const tl = this.tl; const si = tl.sections.findIndex(x => Math.abs(x.t - to) < 1e-3); const S = tl.sections[si]; const out = [];
    const b = barAt(tl, to - 1e-6); const { n, bt } = pulse(b), bl = n * bt;
    const words = S ? wordsFor(S.name || '', this.song.chart?.sections?.[si]?.say).words : [];
    const two = n % 2 === 0 && n >= 4 && to - from >= 2 * bl - 1e-3; let start = to - (two ? 2 : 1) * bl;
    if (isCompound({ beats: Math.round(b.full), unit: b.unit })) { const nb = Math.round(b.full) === 6 && to - from >= 2 * bl - 1e-3 ? 2 : 1; start = to - nb * bl; out.push(...compoundNums(b, nb, start)); }
    else {
    if (two) out.push({ t: start, key: '1', slot: bl / 2 }, { t: start + bl / 2, key: '2', slot: bl / 2 });
    for (let k = 0; k < n; k++) out.push({ t: to - bl + k * bt, key: String(k + 1), slot: bt });
    }
    const sl = bt / Math.max(1, words.length); words.forEach((w, j) => out.push({ t: start - bt + j * sl, key: w, slot: sl, kind: 'word' })); // name: one beat BEFORE the "1"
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
    // one fixed song-time → audio-clock mapping while playback runs smoothly, so every count lands on the grid
    // (no frame-to-frame jitter); re-anchored only on a seek, tempo change or drift over 15 ms
    const A = this.anchor; const pred = A && A.scale === scale ? A.t + (now - A.ctx) * scale : null;
    if (pred == null || Math.abs(pred - t) > 0.015 * scale) this.anchor = { t, ctx: now, scale };
    const play = (q) => { const at = this.anchor.ctx + (q.t - this.anchor.t) / scale; if (at < now - 0.01) return; this.live.push(playCue(c, this.out, this.lib[q.key], Math.max(now, at), q.slot / scale, q.kind || (/^\d$/.test(q.key) ? 'num' : 'word'))); };
    for (const q of this.cues) { if (q.t < this.schedT) continue; if (q.t >= until) break; if (this.ci && q.t < this.ci.to - 1e-3) continue; play(q); }
    if (this.ci) for (const q of this.ci.cues) if (q.t >= this.schedT && q.t < until) play(q);
    this.schedT = until;
    if (this.live.length > 120) this.live = this.live.slice(-60);
  }
  cut() { for (const s of this.live) try { s?.stop(); } catch {} this.live = []; this.schedT = null; this.anchor = null; }
  dispose() { this.cut(); window.removeEventListener('br-routing', this._wire); this._un?.(); }
}
// for the score editor: cues of a song in timeline seconds (bar 1 = 0)
export function songCueTimes(song) { const off = +song.offset || 0; try { return planSong(song).cues.map(q => ({ ...q, t: q.t - off })); } catch { return []; } }
export { playCue };
