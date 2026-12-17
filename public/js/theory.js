// Music theory + song timing helpers shared by app and admin.
export function parseTimeSig(ts) {
  const m = String(ts || '4/4').match(/(\d+)\s*\/\s*(\d+)/);
  return m ? { beats: +m[1], unit: +m[2] } : { beats: 4, unit: 4 };
}

/* BPM is always quarter notes per minute, whatever the meter (as in Logic Pro): 6/8 at 80 = ♪ 160/min,
   ♩. = 53.3 — the two strong beats of a 6/8 bar fall exactly on a 2/4 click at 53.3. x/2 meters: ♩ too. */
export const isCompound = (ts) => !!ts && +ts.unit === 8 && ts.beats % 3 === 0 && ts.beats >= 6;
/** seconds per written beat (one ♪ in x/8, one ♩ in x/4, one 𝅗𝅥 in x/2) */
export const beatSec = (ts, bpm) => (+bpm > 0 ? 240 / (+bpm * (+ts?.unit || 4)) : 0);
/** BPM of the dotted-quarter pulse in compound meters (6/8 at 80 → 53.3) */
export const dottedBpm = (bpm) => Math.round(+bpm / 1.5 * 10) / 10;
/** "♩ = 80 · ♩. = 53.3" in 6/8 · 12/8, "♩ = 120" otherwise */
export const tempoLabel = (ts, bpm) => `♩ = ${bpm}${isCompound(ts) ? ` · ♩. = ${dottedBpm(bpm)}` : ''}`;

const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const FLAT_KEYS = new Set(['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb', 'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm', 'Abm']);

export function pitchClass(name) {
  const m = /^([A-G])([#b]*)/.exec(name || ''); if (!m) return null;
  let p = PC[m[1]]; for (const c of m[2]) p += c === '#' ? 1 : -1;
  return (p + 12) % 12;
}
const keyRoot = (key) => { const m = /^([A-G][#b]?)(m?)/.exec(String(key || '').trim()); return m ? { root: m[1], minor: !!m[2], name: m[1] + m[2] } : null; };

export function semitonesBetween(fromKey, toKey) {
  const a = keyRoot(fromKey), b = keyRoot(toKey);
  if (!a || !b) return 0;
  let d = (pitchClass(b.root) - pitchClass(a.root) + 12) % 12;
  if (d > 6) d -= 12;
  return d;
}

function spell(pc, preferFlat) { return (preferFlat ? FLAT : SHARP)[(pc + 12) % 12]; }

// conventional key names (fewest accidentals): Bb not A#, Eb not D#, F#m not Gbm…
const MAJOR_KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const LETTERS = 'CDEFGAB';
// scale-degree spelling of each interval above the tonic: [letter steps, true = diatonic in major, minor]
const DEG = [[0, 1, 1], [1, 0, 0], [1, 1, 1], [2, 0, 1], [2, 1, 0], [3, 1, 1], [3, 0, 0], [4, 1, 1], [5, 0, 1], [5, 1, 0], [6, 0, 1], [6, 1, 0]];
const ACC = { '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: '##' };
const parseKey = (key) => { const m = /^\s*([A-G])([#b♯♭]?)\s*(m(?!aj)|min|minor)?/i.exec(String(key || '')); if (!m) return null;
  const root = m[1].toUpperCase() + (m[2] || '').replace('♯', '#').replace('♭', 'b'); return { root, pc: pitchClass(root), minor: !!m[3] }; };

/** proper name of the key n semitones away: "Cm"+2 → "Dm", "A"+1 → "Bb" (never A#/D#) */
export function transposeKey(key, n) {
  const k = parseKey(key); if (!k) return key;
  const pc = ((k.pc + (n || 0)) % 12 + 12) % 12;
  const rest = String(key).trim().replace(/^\s*[A-G][#b♯♭]?\s*(m(?!aj)|min|minor)?/i, ''); // keep " (Dorian)", " major"…
  return (k.minor ? MINOR_KEYS[pc] + 'm' : MAJOR_KEYS[pc]) + rest;
}
/** normalise a key name to its conventional spelling ("A#" → "Bb", "D#m" → "Ebm") */
export const normalizeKey = (key) => transposeKey(key, 0);

/** spell a pitch class as a scale degree of the key: Bb/Eb in F, F#/C# in D, chromatic notes as b2 b3 #4/b5 b6 b7 */
export function spellInKey(pc, key) {
  const k = parseKey(normalizeKey(key)); if (!k) return SHARP[(pc + 12) % 12];
  const iv = ((pc - k.pc) % 12 + 12) % 12; const [steps, inMaj, inMin] = DEG[iv];
  const flatKey = FLAT_KEYS.has(k.root + (k.minor ? 'm' : '')) || k.root.includes('b');
  const tries = [steps];
  if (iv === 6) tries[0] = flatKey ? 4 : 3; // b5 in flat keys, #4 in sharp keys
  if (!(k.minor ? inMin : inMaj)) tries.push(steps + (iv === 6 ? (flatKey ? -1 : 1) : 1), steps - 1);
  for (const st of tries) {
    const L = LETTERS[(LETTERS.indexOf(k.root[0]) + st + 7) % 7];
    let a = ((pc - PC[L]) % 12 + 12) % 12; if (a > 6) a -= 12;
    if (Math.abs(a) > 1) continue;
    const name = L + ACC[a];
    const diatonic = k.minor ? inMin : inMaj;
    if (!diatonic && /^(B#|E#|Cb|Fb)$/.test(name)) continue; // no B#/E#/Cb/Fb for chromatic chords
    return name;
  }
  return spell(pc, flatKey);
}

// fix a root's spelling inside its own key: diatonic notes get the key's spelling, and a sharp in a flat key
// (A# in Cm → Bb) or a flat in a sharp key (Db in E → C#) is respelled; other chromatic spellings are kept (C#dim in C)
function fixInKey(root, key) {
  const k = parseKey(normalizeKey(key)); if (!k) return root;
  const pc = pitchClass(root); const want = spellInKey(pc, key);
  const iv = ((pc - k.pc) % 12 + 12) % 12; const diatonic = k.minor ? DEG[iv][2] : DEG[iv][1];
  if (diatonic) return want;
  const flatKey = FLAT_KEYS.has(k.root + (k.minor ? 'm' : '')) || k.root.includes('b');
  const sharpKey = !flatKey && !(k.root === 'C' && !k.minor) && !(k.root === 'A' && k.minor);
  if ((flatKey && root.includes('#')) || (sharpKey && root.includes('b'))) return want;
  return root;
}

// Transpose a chord symbol like "F#m7b5/C#" by n semitones, spelled correctly in the target key:
// each note keeps its scale degree (bVII stays bVII, #IVdim stays #IVdim), so Bb/Eb never come out as A#/D#
export function transposeChord(chord, n, targetKey) {
  if (!chord) return chord;
  if (!targetKey) { if (!n) return chord; return chord.replace(/(^|\/)([A-G][#b]?)/g, (m, pre, root) => pre + spell(pitchClass(root) + n, false)); }
  const tk = parseKey(normalizeKey(targetKey)); if (!tk) return chord;
  const srcKey = transposeKey(targetKey, -(n || 0)); const sk = parseKey(srcKey);
  return chord.replace(/(^|\/)([A-G][#b]?)/g, (m, pre, root) => {
    const r0 = fixInKey(root, srcKey); if (!n) return pre + r0;
    const pc = (pitchClass(r0) + n + 120) % 12;
    const steps = (LETTERS.indexOf(r0[0]) - LETTERS.indexOf(sk.root[0]) + 7) % 7;
    const L = LETTERS[(LETTERS.indexOf(tk.root[0]) + steps) % 7];
    let a = ((pc - PC[L]) % 12 + 12) % 12; if (a > 6) a -= 12;
    const name = Math.abs(a) <= 1 ? L + ACC[a] : null;
    const iv = ((pc - tk.pc) % 12 + 12) % 12; const diatonic = tk.minor ? DEG[iv][2] : DEG[iv][1];
    return pre + (name && (diatonic || !/^(B#|E#|Cb|Fb)$/.test(name)) ? name : spellInKey(pc, targetKey));
  });
}

/* ---------- chart model ----------
 chart = { pickup: beats (0 = none), pickupChords: [{c, beats}],
           sections: [{ name, bars: number (used when no chords), chords: [{c:'Am7', beats:4}] }] }
*/
export function sectionBeats(sec, beatsPerBar) {
  const cb = (sec.chords || []).reduce((n, c) => n + (+c.beats || 0), 0);
  if (cb > 0) return cb;
  return (+sec.bars || 0) * beatsPerBar;
}

// Layout: absolute beat positions. beat 0 = downbeat of bar 1; pickup is negative.
export function chartLayout(chart, timeSig) {
  const { beats: bpb } = parseTimeSig(timeSig);
  const out = { bpb, pickup: Math.max(0, +chart?.pickup || 0), sections: [], totalBars: 0, chords: [] };
  let pos = 0;
  if (out.pickup) {
    let p = -out.pickup;
    for (const c of chart.pickupChords || []) { out.chords.push({ c: c.c, start: p, beats: +c.beats || 1, pickup: true }); p += +c.beats || 1; }
  }
  for (const sec of chart?.sections || []) {
    const len = sectionBeats(sec, bpb);
    const s = { name: sec.name || '', start: pos, beats: len, startBar: Math.floor(pos / bpb) + 1, bars: Math.ceil(len / bpb - 1e-9), incomplete: len % bpb !== 0, chords: [] };
    s.endBar = s.startBar + Math.max(1, s.bars) - 1;
    let p = pos;
    for (const c of sec.chords || []) { const ch = { c: c.c, start: p, beats: +c.beats || bpb, section: out.sections.length }; s.chords.push(ch); out.chords.push(ch); p += ch.beats; }
    out.sections.push(s);
    pos += len;
  }
  out.totalBeats = pos; out.totalBars = Math.ceil(pos / bpb - 1e-9);
  return out;
}

// time (seconds in the audio) <-> beat
export function timing(song) {
  const ts = parseTimeSig(song.timeSig);
  const beat = beatSec(ts, song.bpm);
  const offset = +song.offset || 0;
  return {
    bpb: ts.beats, beat, offset,
    toBeat: (t) => beat ? (t - offset) / beat : 0,
    toTime: (b) => offset + b * beat,
    barToTime: (bar) => offset + (bar - 1) * ts.beats * beat,
  };
}

/* ---------- Tempo / meter timeline ----------
 Sections may change meter and tempo: section.timeSig ('7/8') and section.bpm (per beat of that meter's unit).
 Changes carry forward to later sections. Time t is in seconds, 0 = downbeat of bar 1 (audio time = song.offset + t).
 A section whose chords don't fill the last bar ends with a shorter (odd) bar.
*/
// N bars of click/count recorded before bar 1 in the backing file (tempo & meter of bar 1)
export function prerollDur(song, tl = buildTimeline(song)) {
  const n = Math.max(0, Math.round(+song?.preroll || 0)); if (!n || tl.noTempo) return 0;
  return n * tl.first.ts.beats * beatSec(tl.first.ts, tl.first.bpm);
}

export function buildTimeline(song) {
  const chart = song.chart || {};
  const base = parseTimeSig(song.timeSig);
  const baseBpm = +song.bpm || 0;
  const secs = chart.sections || [];
  // meter/tempo in force at bar 1 (section 0 may override)
  let ts = secs[0]?.timeSig ? parseTimeSig(secs[0].timeSig) : base;
  let bpm = +secs[0]?.bpm || baseBpm || 60;
  const out = { bars: [], sections: [], chords: [], pickup: null, end: 0, noTempo: !baseBpm && !secs.some(x => +x.bpm), first: { ts: { ...ts }, bpm } };
  const pk = Math.max(0, +chart.pickup || 0);
  if (pk) {
    const bd = beatSec(ts, bpm);
    out.pickup = { n: 0, t: -pk * bd, dur: pk * bd, beats: pk, full: ts.beats, unit: ts.unit, bpm, beatDur: bd, sec: -1, pickup: true };
    let p = out.pickup.t;
    for (const c of chart.pickupChords || []) { const bb = +c.beats || 1; out.chords.push({ c: c.c, t: p, dur: bb * bd, beats: bb, sec: -1 }); p += bb * bd; }
  }
  let t = 0, barNo = 1;
  secs.forEach((sec, si) => {
    const pts = ts, pbpm = bpm;
    if (sec.timeSig) ts = parseTimeSig(sec.timeSig);
    if (+sec.bpm) bpm = +sec.bpm;
    const bd = beatSec(ts, bpm);
    const cb = (sec.chords || []).reduce((n, c) => n + (+c.beats || 0), 0);
    const len = cb > 0 ? cb : (+sec.bars || 0) * ts.beats;
    const nBars = Math.ceil(len / ts.beats - 1e-9);
    const rem = Math.round((len % ts.beats) * 1000) / 1000;
    const S = { name: sec.name || '', si, t, startBar: barNo, bars: nBars, endBar: barNo + Math.max(1, nBars) - 1, beats: len, ts: { ...ts }, timeSig: `${ts.beats}/${ts.unit}`, bpm,
      tempoChange: si > 0 && bpm !== pbpm, meterChange: si > 0 && (ts.beats !== pts.beats || ts.unit !== pts.unit), oddLast: rem > 0 ? rem : 0, dur: len * bd };
    for (let k = 0; k < nBars; k++) {
      const bb = k === nBars - 1 && rem > 0 ? rem : ts.beats;
      out.bars.push({ n: barNo + k, t: t + k * ts.beats * bd, dur: bb * bd, beats: bb, full: ts.beats, unit: ts.unit, bpm, beatDur: bd, sec: si });
    }
    let p = t;
    for (const c of sec.chords || []) { const bb = +c.beats || ts.beats; out.chords.push({ c: c.c, t: p, dur: bb * bd, beats: bb, sec: si }); p += bb * bd; }
    out.sections.push(S);
    t += len * bd; barNo += nBars;
  });
  out.end = t; out.totalBars = barNo - 1;
  out.last = { ts: { ...ts }, bpm };
  return out;
}

// Bar containing time t (extrapolates before the start and after the end with the first/last tempo & meter)
export function barAt(tl, t) {
  const bars = tl.bars;
  if (tl.pickup && t >= tl.pickup.t - 1e-9 && t < 0) return tl.pickup;
  if (bars.length && t >= 0 && t < tl.end) {
    let lo = 0, hi = bars.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (bars[mid].t <= t + 1e-9) lo = mid; else hi = mid - 1; }
    return bars[lo];
  }
  if (t >= tl.end && (bars.length || t >= 0)) {
    const { ts, bpm } = bars.length ? tl.last : tl.first; const bd = beatSec(ts, bpm); const bdur = ts.beats * bd;
    const k = Math.floor((t - tl.end) / bdur + 1e-9);
    return { n: (tl.totalBars || 0) + 1 + k, t: tl.end + k * bdur, dur: bdur, beats: ts.beats, full: ts.beats, unit: ts.unit, bpm, beatDur: bd, sec: -2, virtual: true };
  }
  const origin = tl.pickup ? tl.pickup.t : 0;
  const { ts, bpm } = tl.first; const bd = beatSec(ts, bpm); const bdur = ts.beats * bd;
  const k = Math.floor((origin - t) / bdur - 1e-9) + 1;
  return { n: -k, t: origin - k * bdur, dur: bdur, beats: ts.beats, full: ts.beats, unit: ts.unit, bpm, beatDur: bd, sec: -3, virtual: true };
}

// First beat at time >= t: { t, beat (index in full bar), accent, bar, beatDur, bpm, beats }
export function nextBeat(tl, t) {
  let b = barAt(tl, t);
  let k = Math.ceil((t - b.t) / b.beatDur - 1e-6);
  if (k < 0) k = 0;
  if (k >= b.beats - 1e-6) { b = barAt(tl, b.t + b.dur + 1e-7); k = 0; }
  const beat = b.pickup ? Math.round(b.full - b.beats) + k : k;
  return { t: b.t + k * b.beatDur, beat, accent: beat === 0, bar: b.n, beatDur: b.beatDur, bpm: b.bpm, beats: b.full, unit: b.unit, barObj: b };
}

// Tempo / meter markers of a song: [{bar, bpm, timeSig}]
export function tempoMarkers(song) {
  const tl = buildTimeline(song);
  const out = [{ bar: tl.pickup ? 0 : 1, bpm: tl.first.bpm, timeSig: `${tl.first.ts.beats}/${tl.first.ts.unit}` }];
  for (const s of tl.sections) if (s.tempoChange || s.meterChange) out.push({ bar: s.startBar, bpm: s.bpm, timeSig: s.timeSig, name: s.name });
  return out;
}

// Pseudo-song for a setlist break: N bars of click at its own (or the next song's) tempo & meter
export function breakSong(item, nextSong) {
  const bars = Math.max(0, +item.bars || 0);
  return { id: '__break', title: item.label || 'Nghỉ', bpm: +item.bpm || +nextSong?.bpm || 100, timeSig: item.timeSig || nextSong?.timeSig || '4/4', offset: 0,
    chart: { pickup: 0, sections: bars ? [{ name: item.label || 'Nghỉ', bars, chords: [] }] : [] } };
}

// Markers (for jump/loop) from chart sections (time-accurate with tempo changes); fallback to legacy song.markers
export function songMarkers(song) {
  if (song.chart?.sections?.length && (song.bpm || song.chart.sections.some(s => +s.bpm))) {
    const tl = buildTimeline(song); const off = +song.offset || 0;
    return tl.sections.map(s => ({ t: Math.max(0, off + s.t), label: s.name, startBar: s.startBar, endBar: s.endBar }));
  }
  return (song.markers || []).slice().sort((a, b) => a.t - b.t);
}

export const fmtT = (s) => { s = Math.max(0, s || 0); const m = Math.floor(s / 60), r = Math.floor(s % 60); return m + ':' + String(r).padStart(2, '0'); };

/** estimated length of a song in seconds: the backing (or the manual length) if there is one, else the chord
 *  chart played at its tempo map (pickup included). src: 'backing' | 'manual' | 'chart' | '' */
export function songEstimate(song) {
  if (!song) return { sec: 0, src: '' };
  if (Array.isArray(song.est)) return { sec: +song.est[0] || 0, src: song.est[1] || '', chart: +song.est[2] || 0 }; // precomputed by the publisher (library index)
  let chart = 0; try { const tl = buildTimeline(song); chart = tl.bars.length && !tl.noTempo ? tl.end + (tl.pickup ? -tl.pickup.t : 0) : 0; } catch {}
  if (+song.duration > 0) return { sec: +song.duration, src: +song.durationManual > 0 && +song.duration === +song.durationManual ? 'manual' : 'backing', chart };
  return { sec: chart, src: chart > 0 ? 'chart' : '', chart };
}
// Memoized variants for list rows (thousands of songs): recomputed only when a field they depend on changes,
// so they are safe on song objects that are edited in place (Admin).
const memoKey = (s) => `${s.updatedAt || ''}|${s.bpm}|${s.timeSig}|${s.duration}|${s.durationManual}|${s.h || ''}`;
const estMemo = new WeakMap(), tlMemo = new WeakMap();
export function songEstimateCached(song) {
  if (!song) return { sec: 0, src: '' };
  if (Array.isArray(song.est)) return songEstimate(song);
  const k = memoKey(song); const m = estMemo.get(song);
  if (m && m.k === k && m.chart === song.chart) return m.v;
  const v = songEstimate(song); estMemo.set(song, { k, chart: song.chart, v }); return v;
}
/** buildTimeline for display only (do not mutate the result) */
export function timelineCached(song) {
  const k = memoKey(song); const m = tlMemo.get(song);
  if (m && m.k === k && m.chart === song.chart) return m.v;
  const v = buildTimeline(song); tlMemo.set(song, { k, chart: song.chart, v }); return v;
}
export function tempoMarkersCached(song) {
  const tl = timelineCached(song);
  const out = [{ bar: tl.pickup ? 0 : 1, bpm: tl.first.bpm, timeSig: `${tl.first.ts.beats}/${tl.first.ts.unit}` }];
  for (const s of tl.sections) if (s.tempoChange || s.meterChange) out.push({ bar: s.startBar, bpm: s.bpm, timeSig: s.timeSig, name: s.name });
  return out;
}
/** "3:42 · 222 s" */
export const fmtDurS = (sec) => (sec > 0 ? `${fmtT(Math.round(sec))} · ${Math.round(sec)} s` : '—');
export const durSrcLabel = (src) => ({ backing: 'theo backing', manual: 'nhập tay', chart: 'ước tính theo chords chart + tempo' })[src] || '';

/** 'L' (lặng) in a chord chart = a rest: no chord is played for its beats (e.g. L:2 = 2-beat rest) */
export const isRest = (c) => /^l$/i.test(String(c ?? '').trim());

// ---- chord chart ⇄ quick text ("[Verse 6/8 150bpm] C G Am:2 %") — shared by Admin and the member song editor ----
export function parseChordTokens(text, bpb, prev) {
  const out = [];
  for (const tok of String(text).split(/[\s|]+/).filter(Boolean)) {
    if (tok === '%' || tok === '-') { const p = out[out.length - 1] || prev; if (p) out.push({ c: p.c, beats: bpb }); continue; }
    const m = /^(.+?)(?::(\d*(?:[.,]\d+)?))?$/.exec(tok);
    const bv = m[2] ? Math.round(parseFloat(m[2].replace(',', '.')) * 4) / 4 : bpb;
    out.push({ c: isRest(m[1]) ? 'L' : m[1], beats: bv >= 0.25 ? bv : bpb });
  }
  return out;
}
export function chartToText(chart, bpb) {
  const lines = [];
  if (chart.pickup) lines.push(`[Lấy đà ${chart.pickup}] ` + (chart.pickupChords || []).map(c => c.c + (c.beats !== chart.pickup ? ':' + c.beats : '')).join(' '));
  for (const s of chart.sections || []) {
    lines.push(`[${s.name || 'Đoạn'}${s.timeSig ? ' ' + s.timeSig : ''}${s.bpm ? ' ' + s.bpm + 'bpm' : ''}${!s.chords?.length && s.bars ? ' ' + s.bars + ' ô' : ''}]`);
    let row = [], acc = 0;
    for (const c of s.chords || []) { row.push(c.c + (c.beats !== bpb ? ':' + c.beats : '')); acc += c.beats; if (acc >= bpb * 4) { lines.push(row.join(' ')); row = []; acc = 0; } }
    if (row.length) lines.push(row.join(' '));
  }
  return lines.join('\n');
}
export function textToChart(text, bpb) {
  const chart = { pickup: 0, pickupChords: [], sections: [] };
  let cur = null; let beatsNow = bpb;
  for (const raw of text.split('\n')) {
    const line = raw.trim(); if (!line) continue;
    const h = /^\[(.+?)\]\s*(.*)$/.exec(line);
    if (h) {
      const name = h[1].trim();
      const pk = /^(lấy đà|lay da|pickup)\s*(\d+(?:[.,]\d+)?)?/i.exec(name);
      if (pk) { chart.pickup = parseFloat((pk[2] || "1").replace(",", ".")) || 1; chart.pickupChords = parseChordTokens(h[2], chart.pickup); cur = null; continue; }
      let nm = name; const ex = {};
      nm = nm.replace(/\s+(\d+(?:[.,]\d+)?)\s*bpm\b/i, (_, v) => { ex.bpm = parseFloat(v.replace(',', '.')); return ''; });
      nm = nm.replace(/\s+(\d{1,2}\/\d{1,2})\b/, (_, v) => { ex.timeSig = v; return ''; });
      const nb = /^(.*?)\s+(\d+)\s*ô$/i.exec(nm);
      cur = { name: (nb ? nb[1] : nm).trim(), bars: nb ? +nb[2] : 0, chords: [], ...ex };
      if (ex.timeSig) beatsNow = parseTimeSig(ex.timeSig).beats;
      chart.sections.push(cur);
      if (h[2]) cur.chords.push(...parseChordTokens(h[2], beatsNow));
      continue;
    }
    if (!cur) { cur = { name: 'Đoạn', bars: 0, chords: [] }; chart.sections.push(cur); }
    cur.chords.push(...parseChordTokens(line, beatsNow, cur.chords[cur.chords.length - 1]));
  }
  return chart;
}

