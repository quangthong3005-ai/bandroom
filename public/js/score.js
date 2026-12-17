import { stereoOut, scheduleClick, getCtx, stereoGain, connectRoute, routeFor, routingOn } from './audio.js';
import { buildTimeline, transposeChord, isRest, isCompound } from './theory.js';
import { playCue } from './countgen.js';
// BandRoom notation engine: score model + editing ops + VexFlow rendering + playback + MusicXML export.
// Shared by the admin editor (read/write) and the member app (read-only with playhead).

export const TPQ = 480;
export const DUR = { w: 1920, h: 960, q: 480, '8': 240, '16': 120, '32': 60 };
export const DUR_ORDER = ['w', 'h', 'q', '8', '16', '32'];
export const DUR_NAMES = { w: 'Nốt tròn', h: 'Nốt trắng', q: 'Nốt đen', '8': 'Móc đơn', '16': 'Móc kép', '32': 'Móc ba' };
const STEPS = 'CDEFGAB';
const STEP_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const KEY_NAMES = { '-7': 'Cb / Abm', '-6': 'Gb / Ebm', '-5': 'Db / Bbm', '-4': 'Ab / Fm', '-3': 'Eb / Cm', '-2': 'Bb / Gm', '-1': 'F / Dm', '0': 'C / Am', '1': 'G / Em', '2': 'D / Bm', '3': 'A / F#m', '4': 'E / C#m', '5': 'B / G#m', '6': 'F# / D#m', '7': 'C# / A#m' };
const KEY_SPEC = { '-7': 'Cb', '-6': 'Gb', '-5': 'Db', '-4': 'Ab', '-3': 'Eb', '-2': 'Bb', '-1': 'F', '0': 'C', '1': 'G', '2': 'D', '3': 'A', '4': 'E', '5': 'B', '6': 'F#', '7': 'C#' };
const SHARP_ORDER = 'FCGDAEB', FLAT_ORDER = 'BEADGCF';
export const CLEFS = { treble: { top: { s: 'F', o: 5 }, rest: 'b/4', def: { s: 'C', o: 5 } }, bass: { top: { s: 'A', o: 3 }, rest: 'd/3', def: { s: 'D', o: 3 } }, alto: { top: { s: 'G', o: 4 }, rest: 'c/4', def: { s: 'C', o: 4 } } };

export const evTicks = (e) => DUR[e.d] * (e.dots === 2 ? 1.75 : e.dots === 1 ? 1.5 : 1);
export const clone = (o) => JSON.parse(JSON.stringify(o));
export function timeSigOf(score, mi) { const m = /(\d+)\/(\d+)/.exec((mi != null && score.measures?.[mi]?.ts) || score.timeSig || '4/4'); return { beats: +m[1], unit: +m[2] }; }
export function barTicks(score, mi) { const t = timeSigOf(score, mi); return t.beats * (1920 / t.unit); }
export function measureCap(score, mi) { const m = score.measures?.[mi]; if (m?.cap) return m.cap; return mi === 0 && score.pickupTicks ? score.pickupTicks : barTicks(score, mi); }
export function keyAlter(fifths, step) {
  if (fifths > 0 && SHARP_ORDER.slice(0, fifths).includes(step)) return 1;
  if (fifths < 0 && FLAT_ORDER.slice(0, -fifths).includes(step)) return -1;
  return 0;
}
const dia = (k) => k.o * 7 + STEPS.indexOf(k.s);
const fromDia = (n) => ({ s: STEPS[((n % 7) + 7) % 7], o: Math.floor(n / 7) });
export const midiOf = (k) => 12 * (k.o + 1) + STEP_PC[k.s] + (k.a || 0);

// Greedy split of a tick span into notatable (undotted/dotted) durations
export function decompose(ticks) {
  const out = [];
  const opts = [];
  for (const d of DUR_ORDER) { opts.push({ d, dots: 1, t: DUR[d] * 1.5 }); opts.push({ d, dots: 0, t: DUR[d] }); }
  opts.sort((a, b) => b.t - a.t);
  while (ticks > 0) {
    const o = opts.find(o => o.t <= ticks + 0.001);
    if (!o) break;
    out.push({ d: o.d, dots: o.dots }); ticks -= o.t;
  }
  return out;
}

export function newScore({ title = 'Bản nhạc mới', composer = '', tempo = 100, timeSig = '4/4', keyFifths = 0, staves = [{ name: '', clef: 'treble' }], measures = 8, pickupTicks = 0 } = {}) {
  const sc = { v: 1, title, composer, tempo, timeSig, keyFifths, pickupTicks, staves, measures: [] };
  for (let i = 0; i < measures; i++) sc.measures.push(emptyMeasure(sc, i));
  return sc;
}
export function emptyMeasure(score, mi) {
  const cap = measureCap(score, mi);
  return { staves: score.staves.map(() => decompose(cap).map(x => ({ r: true, ...x }))) };
}
export function ensureMeasures(score, n) { while (score.measures.length < n) score.measures.push(emptyMeasure(score, score.measures.length)); }

// events of a staff in a measure with start ticks
export function withStarts(evs) { let t = 0; return evs.map((e, i) => { const r = { e, i, start: t, end: t + evTicks(e) }; t = r.end; return r; }); }

// Overwrite [t, t+len) in measure m, staff s with pieces built by makeEv(pieceDur, isLast) — handles splitting into next measures with ties.
// Returns {m, t} position after the write, and the list of written refs.
export function writeSpan(score, m, s, t, len, makeEv) {
  const written = [];
  while (len > 0.001) {
    ensureMeasures(score, m + 1);
    const cap = measureCap(score, m);
    if (t >= cap) { m++; t = 0; continue; }
    const chunk = Math.min(len, cap - t);
    const pieces = decompose(chunk);
    for (let p = 0; p < pieces.length; p++) {
      const pc = pieces[p];
      const pt = DUR[pc.d] * (pc.dots ? 1.5 : 1);
      const isLast = p === pieces.length - 1 && chunk >= len - 0.001;
      const ev = makeEv(pc, isLast);
      overwrite(score, m, s, t, pt, ev);
      written.push({ m, s, t });
      t += pt;
    }
    len -= chunk;
    if (t >= cap - 0.001 && len > 0.001) { m++; t = 0; }
  }
  return { m, t, written };
}

function overwrite(score, m, s, t, len, ev) {
  const list = withStarts(score.measures[m].staves[s]);
  const out = []; let placed = false;
  const rests = (n) => decompose(n).map(x => ({ r: true, ...x }));
  for (const r of list) {
    if (r.end <= t + 0.001) { out.push(r.e); continue; }
    if (r.start >= t + len - 0.001) { if (!placed) { out.push(ev); placed = true; } out.push(r.e); continue; }
    if (r.start < t - 0.001) out.push(...rests(t - r.start));
    if (!placed) { out.push(ev); placed = true; }
    if (r.end > t + len + 0.001) out.push(...rests(r.end - (t + len)));
  }
  if (!placed) out.push(ev);
  score.measures[m].staves[s] = out;
}

// position helpers
export function eventAt(score, m, s, t) {
  const list = withStarts(score.measures[m]?.staves[s] || []);
  return list.find(r => t >= r.start - 0.001 && t < r.end - 0.001) || null;
}
export function nextPos(score, m, s, t, dir) {
  const list = withStarts(score.measures[m].staves[s]);
  let idx = list.findIndex(r => t >= r.start - 0.001 && t < r.end - 0.001);
  if (idx < 0) idx = list.length;
  idx += dir;
  if (idx < 0) { if (m === 0) return { m, t: 0 }; const pl = withStarts(score.measures[m - 1].staves[s]); return { m: m - 1, t: pl[pl.length - 1].start }; }
  if (idx >= list.length) { if (m + 1 >= score.measures.length) return { m, t: list[list.length - 1].start }; return { m: m + 1, t: 0 }; }
  return { m, t: list[idx].start };
}
export function prevPitch(score, m, s, t) {
  for (let mi = m; mi >= 0; mi--) {
    const list = withStarts(score.measures[mi].staves[s]).reverse();
    for (const r of list) if (!r.e.r && (mi < m || r.start < t)) return r.e.keys[r.e.keys.length - 1];
  }
  return null;
}
// choose octave of a letter closest to reference pitch
export function nearestPitch(step, ref, fifths) {
  const base = dia(ref);
  let best = null;
  for (let o = ref.o - 1; o <= ref.o + 1; o++) {
    const k = { s: step, o };
    if (!best || Math.abs(dia(k) - base) < Math.abs(dia(best) - base)) best = k;
  }
  return { s: best.s, o: best.o, a: keyAlter(fifths, step) };
}
export function shiftDiatonic(k, n, fifths) { const p = fromDia(dia(k) + n); return { ...p, a: keyAlter(fifths, p.s) }; }
export function shiftSemitone(k, dir, fifths) {
  // simple: change alteration; wrap to next step when exceeding ±1
  let a = (k.a || 0) + dir;
  if (a > 1) { const p = fromDia(dia(k) + 1); const target = midiOf(k) + 1; a = target - midiOf({ ...p, a: 0 }); return { ...p, a }; }
  if (a < -1) { const p = fromDia(dia(k) - 1); const target = midiOf(k) - 1; a = target - midiOf({ ...p, a: 0 }); return { ...p, a }; }
  return { ...k, a };
}

// spell a MIDI pitch in a key: prefer the key signature's note, then a natural, then ♯ in sharp keys / ♭ in flat keys
export function spellMidi(midi, fifths, refOct) {
  const opts = [];
  for (const st of STEPS) for (const a of [-1, 0, 1]) { const pc = ((STEP_PC[st] + a) % 12 + 12) % 12; if (pc !== ((midi % 12) + 12) % 12) continue;
    const o = Math.floor((midi - STEP_PC[st] - a) / 12) - 1; const score = (keyAlter(fifths, st) === a ? 0 : a === 0 ? 1 : (a > 0) === (fifths >= 0) ? 2 : 3); opts.push({ s: st, o, a, score }); }
  opts.sort((x, y) => x.score - y.score); const b = opts[0]; return { s: b.s, o: b.o, a: b.a };
}
const FIFTHS_OF_SEMI = (f, n) => { let x = ((f + n * 7) % 12 + 12) % 12; if (x > 6) x -= 12; return x; }; // −6 … +6
// whole score up/down n semitones (notes respelled in the new key, chord symbols transposed, rhythm slashes untouched)
export function transposeScore(score, n, targetKey) {
  if (!n) { if (!targetKey) return score; const sc = clone(score); // same key: only fix chord-symbol spellings
    for (const m of sc.measures) for (const evs of m.staves) for (const e of evs) if (e.ch) e.ch = transposeChord(e.ch, 0, targetKey);
    return sc; }
  const sc = clone(score); const f = targetKey ? keyFifthsOf(targetKey) : FIFTHS_OF_SEMI(sc.keyFifths || 0, n);
  sc.keyFifths = f;
  for (const m of sc.measures) for (const evs of m.staves) for (const e of evs) {
    if (e.ch) e.ch = transposeChord(e.ch, n, targetKey);
    if (!e.r && !e.sl && e.keys) e.keys = e.keys.map(k => spellMidi(midiOf(k) + n, f));
  }
  return sc;
}

// put lyrics (bar → words) under the notes of each bar: one word per note, the rest on the last note; hand-entered lyrics win
export function applyLyrics(score, song, bars) {
  if (!bars || !Object.keys(bars).length) return score;
  const sc = clone(score); const f = sc.firstBar ?? (sc.pickupTicks ? 1 : 0);
  if (sc.measures.some(m => m.staves[0]?.some(e => e.ly))) return score;
  for (const [n, text] of Object.entries(bars)) {
    const m = sc.measures[f + +n - 1]; if (!m) continue;
    const evs = (m.staves[0] || []).filter(e => !e.r); if (!evs.length) continue;
    const words = String(text).split(/\s+/).filter(Boolean);
    evs.forEach((e, i) => { const w = i < evs.length - 1 ? words[i] : words.slice(i).join(' '); if (w) e.ly = w; });
  }
  return sc;
}

// Rebar the whole score (after time signature / pickup change)
export function rebar(score, newTimeSig, newPickup) {
  const streams = score.staves.map((_, s) => score.measures.flatMap(m => m.staves[s]));
  const old = clone(score);
  score.timeSig = newTimeSig; score.pickupTicks = newPickup;
  score.measures = [];
  const total = Math.max(...streams.map(st => st.reduce((n, e) => n + evTicks(e), 0)));
  // enough measures
  let n = 0, acc = 0; while (acc < total - 0.001) { acc += measureCap(score, n); n++; }
  for (let i = 0; i < Math.max(1, n); i++) score.measures.push(emptyMeasure(score, i));
  streams.forEach((st, s) => {
    let m = 0, t = 0;
    for (const e of st) {
      const len = evTicks(e);
      const base = clone(e);
      const pos = writeSpan(score, m, s, t, len, (pc, isLast) => ({ ...base, d: pc.d, dots: pc.dots, tie: e.r ? undefined : (isLast ? e.tie : true) }));
      m = pos.m; t = pos.t;
    }
  });
  return old;
}

/* ---------------- rendering ---------------- */
let vfReady = null;
export function loadVexFlow(base = 'vendor/vexflow/') {
  if (window.Vex?.Flow) return Promise.resolve(window.Vex.Flow);
  if (vfReady) return vfReady;
  vfReady = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = base + 'vexflow-bravura.js';
    s.onload = () => res(window.Vex.Flow); s.onerror = () => { vfReady = null; rej(new Error('vexflow')); };
    document.head.appendChild(s);
  });
  return vfReady;
}

const EV_W = { w: 46, h: 40, q: 34, '8': 30, '16': 26, '32': 24 };
function measureMinWidth(score, mi) {
  let w = 0;
  for (const evs of score.measures[mi].staves) {
    let sw = 0;
    for (const e of evs) {
      sw += EV_W[e.d] + (e.dots ? 8 : 0) + (e.keys?.some(k => k.a) ? 10 : 0);
      if (e.ch) sw = Math.max(sw, 0) + Math.max(0, e.ch.length * 7 - EV_W[e.d]);
      if (e.ly) sw += Math.max(0, e.ly.length * 6.5 - EV_W[e.d]);
      if (e.txt) sw = Math.max(sw, e.txt.length * 6.2);
    }
    w = Math.max(w, sw);
  }
  return Math.max(70, w + 24);
}

/**
 * Render score into el (SVG). opts: {width, sel:{m,s,i}, cursor:{m,s,t}, inputMode, scale}
 * returns layout info {measures:[{m,x,y,w,h,line}], notes:[{m,s,i,x,w,y0,y1}], staves:[{m,s,stave}], height}
 */
export function renderScore(VF, el, score, opts = {}) {
  el.innerHTML = '';
  const width = Math.max(320, opts.width || el.clientWidth || 800);
  const scale = opts.scale || 1;
  const W = width / scale;
  const keySpec = KEY_SPEC[String(score.keyFifths || 0)];
  const nStaves = score.staves.length;
  const STAFF_GAP = 100, SYS_GAP = 72, TOP = 70, LEFT = 14, RIGHT = 10;
  const headExtra = (first) => 36 + Math.abs(score.keyFifths || 0) * 10 + (first ? 28 : 0);

  // line breaking — every section starts a new line and is split evenly (8 bars → 2 × 4, 4 bars → 1 line, 10 → 2 × 5, 16 → 4 × 4)
  const avail0 = W - LEFT - RIGHT;
  const isSecStart = (m) => !!m.sec || /^\s*\[/.test(m.staves?.[0]?.[0]?.txt || '');
  const groups = []; let g = [];
  score.measures.forEach((m, mi) => {
    const countInEnd = score.countIn && mi === score.countIn; // count-in bars sit on their own line
    if (g.length && (isSecStart(m) || countInEnd)) { groups.push(g); g = []; }
    g.push(mi);
  });
  if (g.length) groups.push(g);
  const lines = [];
  for (const grp of groups) {
    const ws = grp.map(mi => measureMinWidth(score, mi)); const N = grp.length;
    const avgW = ws.reduce((a, b) => a + b, 0) / N; const head = headExtra(grp[0] === 0);
    const cap = Math.max(1, Math.min(6, Math.floor((avail0 - head) / avgW)));
    let sizes = null;
    if (N <= cap) sizes = [N];
    else {
      for (let L = Math.ceil(N / cap); L <= N && !sizes; L++) if (N % L === 0 && N / L >= 2 && N / L <= cap) sizes = Array(L).fill(N / L);
      if (!sizes) { const L = Math.ceil(N / Math.min(cap, 4)); sizes = Array.from({ length: L }, (_, k) => Math.floor(N / L) + (k < N % L ? 1 : 0)); }
    }
    let k = 0;
    for (const n of sizes) {
      // still too wide (dense bars)? fall back to filling greedily
      let cur = [], curW = 0;
      for (const mi of grp.slice(k, k + n)) {
        const mw = measureMinWidth(score, mi); const extra = cur.length ? 0 : headExtra(mi === 0);
        if (cur.length && curW + mw > avail0) { lines.push(cur); cur = []; curW = 0; }
        cur.push({ mi, w: mw + (cur.length ? 0 : headExtra(mi === 0)) }); curW += mw + (cur.length === 1 ? headExtra(mi === 0) : 0);
      }
      if (cur.length) lines.push(cur);
      k += n;
    }
  }
  const sysH = (nStaves - 1) * STAFF_GAP + 40;
  const titleH = opts.header === false ? 0 : 56;
  const height = (TOP + titleH + lines.length * (sysH + SYS_GAP) + 30);

  const renderer = new VF.Renderer(el, VF.Renderer.Backends.SVG);
  renderer.resize(width, height * scale);
  const ctx = renderer.getContext();
  ctx.scale(scale, scale);
  const svg = el.querySelector('svg'); svg.style.display = 'block';

  if (opts.header !== false) {
    ctx.save(); ctx.setFont('Arial', 22, 'bold'); ctx.fillText(score.title || '', W / 2 - (score.title || '').length * 5.8, 34); ctx.restore();
    ctx.save(); ctx.setFont('Arial', 12, ''); if (score.composer) ctx.fillText(score.composer, W - RIGHT - score.composer.length * 8.2 - 8, 56);
    ctx.fillText(isCompound(timeSigOf(score)) ? `♩. = ${Math.round((score.tempo || 0) * 2 / 3 * 10) / 10}  (♪ = ${Math.round((score.tempo || 0) * 2)})` : timeSigOf(score).unit === 8 ? `♪ = ${Math.round((score.tempo || 0) * 2)}` : `♩ = ${score.tempo || ''}`, LEFT + 4, 56); ctx.restore();
  }

  const layout = { measures: [], notes: [], staves: [], height, scale, lines: lines.length };
  const tieQueue = []; // per staff, previous note waiting for tie
  const pendingTie = score.staves.map(() => null);

  lines.forEach((line, li) => {
    const total = line.reduce((n, x) => n + x.w, 0);
    const isLast = li === lines.length - 1;
    const avail = W - LEFT - RIGHT;
    const stretch = line.length <= 2 && total < avail * 0.45 ? Math.min(2, avail / total) : avail / total; // lines are justified; a lone 1–2 bar tag doesn't balloon
    let x = LEFT;
    const y0 = TOP + titleH + li * (sysH + SYS_GAP) - 30;
    const lineStaves = [];
    line.forEach(({ mi, w }, k) => {
      const mw = w * stretch;
      const staves = score.staves.map((st, s) => {
        const stave = new VF.Stave(x, y0 + s * STAFF_GAP, mw);
        if (k === 0) { stave.addClef(st.clef || 'treble'); if (score.keyFifths) stave.addKeySignature(keySpec); }
        const msig = score.measures[mi].ts || score.timeSig || '4/4', psig = mi ? (score.measures[mi - 1].ts || score.timeSig || '4/4') : null;
        if (mi === 0 || msig !== psig) stave.addTimeSignature(msig);
        if (mi === score.measures.length - 1) stave.setEndBarType(VF.Barline.type.END);
        stave.setContext(ctx);
        return stave;
      });
      const startX = Math.max(...staves.map(s => s.getNoteStartX()));
      staves.forEach(s => s.setNoteStartX(startX));
      staves.forEach(s => s.draw());
      if (k === 0) {
        const bn = score.firstBar != null ? mi - score.firstBar + 1 : mi + (score.pickupTicks ? 0 : 1); if (bn >= 1) { ctx.save(); ctx.setFont('Arial', 10, ''); ctx.fillText(String(bn), x, y0 + 8); ctx.restore(); }
        if (score.staves[0]?.name || score.staves.length > 1) {
          // staff names only on the very first line
        }
      }
      // notes
      const ts = timeSigOf(score, mi);
      const voices = [], allNotes = [], beamsAll = [], refs = [];
      const slA = keyAlter(score.keyFifths || 0, 'B'); const slashKey = `b${slA > 0 ? '#' : slA < 0 ? 'b' : ''}/4`; // rhythm slash: pitch-less, spelled to the key so no accidental shows
      score.measures[mi].staves.forEach((evs, s) => {
        const clef = score.staves[s].clef || 'treble';
        const allRest = evs.every(e => e.r);
        const notes = [];
        if (allRest) {
          const n = new VF.StaveNote({ clef, keys: [CLEFS[clef].rest], duration: 'wr', align_center: true });
          notes.push(n); refs.push({ n, m: mi, s, i: 0, rest: true });
          n._br = { m: mi, s, i: 0 };
        } else evs.forEach((e, i) => {
          const keys = e.r ? [CLEFS[clef].rest] : e.sl ? [slashKey] : e.keys.slice().sort((a, b) => dia(a) - dia(b)).map(k => `${k.s.toLowerCase()}${k.a > 0 ? '#'.repeat(k.a) : k.a < 0 ? 'b'.repeat(-k.a) : ''}/${k.o}`);
          const n = new VF.StaveNote({ clef, keys, duration: e.d + (e.r ? 'r' : e.sl ? 's' : ''), auto_stem: !e.sl, stem_direction: e.sl ? 1 : undefined });
          if (e.dots) VF.Dot.buildAndAttach([n], { all: true });
          if (e.dots === 2) VF.Dot.buildAndAttach([n], { all: true });
          if (e.ch) n.addModifier(new VF.Annotation(e.ch).setFont('Arial', 15, 'bold').setVerticalJustification(VF.Annotation.VerticalJustify.TOP), 0);
          if (e.ly) n.addModifier(new VF.Annotation(e.ly).setFont('Arial', 12, '').setVerticalJustification(VF.Annotation.VerticalJustify.BOTTOM), 0);
          if (e.txt) n.addModifier(new VF.Annotation(e.txt).setFont('Arial', 11, 'italic').setVerticalJustification(VF.Annotation.VerticalJustify.TOP), 0);
          for (const a of e.art || []) n.addModifier(new VF.Articulation(a).setPosition(a === 'a@a' ? VF.Modifier.Position.ABOVE : (n.getStemDirection() === 1 ? VF.Modifier.Position.BELOW : VF.Modifier.Position.ABOVE)), 0);
          const sel = opts.sel && opts.sel.m === mi && opts.sel.s === s && opts.sel.i === i;
          if (sel) n.setStyle({ fillStyle: '#1F6FEB', strokeStyle: '#1F6FEB' });
          if (opts.playing && opts.playing.m === mi && opts.playing.s === s && opts.playing.i === i) n.setStyle({ fillStyle: '#E0457B', strokeStyle: '#E0457B' });
          n._br = { m: mi, s, i };
          notes.push(n); refs.push({ n, m: mi, s, i, e });
        });
        const voice = new VF.Voice({ num_beats: ts.beats, beat_value: ts.unit }).setMode(VF.Voice.Mode.SOFT).addTickables(notes);
        if (!allRest && score.keyFifths !== undefined) try { VF.Accidental.applyAccidentals([voice], keySpec); } catch {}
        let beams = [];
        if (!allRest) try { beams = VF.Beam.generateBeams(notes.filter(n => !n.isRest()), { groups: ts.unit === 8 && ts.beats % 3 === 0 ? [new VF.Fraction(3, 8)] : undefined }); } catch {}
        voices.push({ voice, s }); allNotes.push(notes); beamsAll.push(...beams);
      });
      const fmt = new VF.Formatter();
      voices.forEach(v => fmt.joinVoices([v.voice]));
      try { fmt.format(voices.map(v => v.voice), Math.max(20, staves[0].getNoteEndX() - startX - 10)); } catch (err) { console.warn(err); }
      voices.forEach(v => v.voice.draw(ctx, staves[v.s]));
      beamsAll.forEach(b => b.setContext(ctx).draw());
      // ties
      score.measures[mi].staves.forEach((evs, s) => {
        const notes = allNotes[s];
        if (evs.every(e => e.r)) { pendingTie[s] = null; return; }
        evs.forEach((e, i) => {
          const n = notes[i];
          if (pendingTie[s] && !e.r) {
            const p = pendingTie[s];
            const idx = e.keys.map((_, j) => j);
            try {
              if (p.line === li) new VF.StaveTie({ first_note: p.n, last_note: n, first_indices: p.idx, last_indices: idx }).setContext(ctx).draw();
              else { new VF.StaveTie({ first_note: p.n, first_indices: p.idx, last_indices: p.idx }).setContext(ctx).draw(); new VF.StaveTie({ last_note: n, first_indices: idx, last_indices: idx }).setContext(ctx).draw(); }
            } catch {}
          }
          pendingTie[s] = (!e.r && e.tie) ? { n, idx: e.keys.map((_, j) => j), line: li } : null;
        });
      });
      // record layout
      const top = staves[0].getYForLine(0) - 10, bot = staves[staves.length - 1].getYForLine(4) + 10;
      layout.measures.push({ m: mi, x, y: top, w: mw, h: bot - top, line: li, sx: startX });
      staves.forEach((st, s) => layout.staves.push({ m: mi, s, stave: st, x, w: mw, top: st.getYForLine(0), spacing: st.getSpacingBetweenLines(), clef: score.staves[s].clef || 'treble' }));
      for (const r of refs) {
        let nx = 0, nw = 14; try { nx = r.n.getAbsoluteX(); nw = r.n.getGlyphWidth ? r.n.getGlyphWidth() : 14; } catch {}
        layout.notes.push({ m: r.m, s: r.s, i: r.i, x: nx, w: Math.max(12, nw), rest: !!r.rest, tick: r.rest ? 0 : withStarts(score.measures[r.m].staves[r.s])[r.i]?.start || 0 });
      }
      lineStaves.push(staves);
      x += mw;
    });
    // system connectors
    if (nStaves > 1) {
      const first = lineStaves[0];
      new VF.StaveConnector(first[0], first[nStaves - 1]).setType(VF.StaveConnector.type.SINGLE_LEFT).setContext(ctx).draw();
      for (let s = 0; s < nStaves - 1; s++) {
        if (score.staves[s].group && score.staves[s].group === score.staves[s + 1].group) new VF.StaveConnector(first[s], first[s + 1]).setType(VF.StaveConnector.type.BRACE).setContext(ctx).draw();
      }
      for (const st of lineStaves) new VF.StaveConnector(st[0], st[nStaves - 1]).setType(VF.StaveConnector.type.SINGLE_RIGHT).setContext(ctx).draw();
    }
    // staff names on first line
    if (li === 0) score.staves.forEach((st, s) => { if (st.name) { ctx.save(); ctx.setFont('Arial', 10, 'bold'); ctx.fillText(st.name, LEFT, y0 + s * STAFF_GAP + 28); ctx.restore(); } });
  });

  // cursor caret (note input)
  if (opts.cursor) {
    const c = opts.cursor;
    const evr = eventAt(score, c.m, c.s, c.t);
    const st = layout.staves.find(x => x.m === c.m && x.s === c.s);
    if (st) {
      const allRest = score.measures[c.m].staves[c.s].every(e => e.r);
      let cx;
      if (allRest) { const cap = measureCap(score, c.m); const meas = layout.measures.find(x => x.m === c.m); cx = meas.sx + (meas.x + meas.w - meas.sx - 12) * (c.t / cap); }
      else { const n = evr && layout.notes.find(n => n.m === c.m && n.s === c.s && n.i === evr.i); cx = n ? n.x - 3 : st.x + 20; }
      const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      r.setAttribute('x', cx * scale); r.setAttribute('y', (st.top - 14) * scale); r.setAttribute('width', 18 * scale); r.setAttribute('height', (st.spacing * 4 + 28) * scale);
      r.setAttribute('fill', 'rgba(31,111,235,.16)'); r.setAttribute('stroke', '#1F6FEB'); r.setAttribute('rx', 3);
      svg.appendChild(r);
    }
  }
  return layout;
}

// y (unscaled) -> pitch on a stave
export function pitchFromY(stInfo, y, fifths) {
  const steps = Math.round((y - stInfo.top) / (stInfo.spacing / 2));
  const top = CLEFS[stInfo.clef].top;
  const p = fromDia(dia(top) - steps);
  return { ...p, a: keyAlter(fifths, p.s) };
}

/* ---------------- playhead that follows the notes ---------------- */
// x (layout units) of tick `tick` inside measure mi: glides from note to note (staff 0), so the line sits on each note as it sounds
export function xAtTick(layout, score, mi, tick) {
  const m = layout.measures.find(x => x.m === mi); if (!m) return null;
  const cap = measureCap(score, mi);
  const pts = layout.notes.filter(n => n.m === mi && n.s === 0 && !n.rest).map(n => ({ tick: n.tick, x: n.x + Math.min(n.w, 14) / 2 })).sort((a, b) => a.tick - b.tick);
  if (!pts.length || pts[0].tick > 0) pts.unshift({ tick: 0, x: m.sx + 4 });
  pts.push({ tick: cap, x: m.x + m.w - 4 });
  let k = 0; while (k + 1 < pts.length - 1 && pts[k + 1].tick <= tick) k++;
  const a = pts[k], b = pts[k + 1]; const f = b.tick > a.tick ? Math.max(0, Math.min(1, (tick - a.tick) / (b.tick - a.tick))) : 0;
  return { x: a.x + (b.x - a.x) * f, m };
}

/* ---------------- sheet sound: rhythm slashes = soft shaker tick, notes = mellow e-piano ---------------- */
let noiseBuf = null;
function noise(c) { if (noiseBuf && noiseBuf.sampleRate === c.sampleRate) return noiseBuf; const n = Math.floor(c.sampleRate * 0.12); noiseBuf = c.createBuffer(1, n, c.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1; return noiseBuf; }
export function playPerc(c, dest, at, accent = false) {
  const src = c.createBufferSource(); src.buffer = noise(c);
  const hp = c.createBiquadFilter(); hp.type = 'bandpass'; hp.frequency.value = 7200; hp.Q.value = 0.9;
  const g = c.createGain(); const lvl = accent ? 0.55 : 0.4;
  g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(lvl, at + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.065);
  src.connect(hp); hp.connect(g); g.connect(dest); src.start(at); src.stop(at + 0.09);
  return src;
}
export function playTone(c, dest, at, midi, dur) {
  const f = 440 * Math.pow(2, (midi - 69) / 12); const len = Math.min(Math.max(0.18, dur), 2.4);
  const o1 = c.createOscillator(), o2 = c.createOscillator(), g = c.createGain(), g2 = c.createGain(), lp = c.createBiquadFilter();
  o1.type = 'sine'; o1.frequency.value = f; o2.type = 'sine'; o2.frequency.value = f * 2.001; g2.gain.value = 0.18;
  lp.type = 'lowpass'; lp.frequency.value = Math.min(4000, f * 6);
  const peak = 0.32 * Math.min(1, 1.6 - midi / 128); // a touch softer up high
  g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(peak, at + 0.006);
  g.gain.exponentialRampToValueAtTime(peak * 0.45, at + Math.min(0.35, len * 0.6)); g.gain.setTargetAtTime(0.0001, at + len, 0.06);
  o1.connect(g); o2.connect(g2); g2.connect(g); g.connect(lp); lp.connect(dest);
  o1.start(at); o2.start(at); o1.stop(at + len + 0.4); o2.stop(at + len + 0.4);
  return [o1, o2];
}
// timed sheet events (seconds of the score, ties merged): {t, dur, kind: 'perc'|'note', midi, accent}
export function soundEvents(score) {
  const tm = tempoMap(score); const out = [];
  score.staves.forEach((_, s) => {
    const open = {}; let slOpen = null;
    score.measures.forEach((m, mi) => {
      const { t: mt, spq } = tm.measures[mi]; const sec = (ticks) => ticks / TPQ * spq;
      for (const r of withStarts(m.staves[s])) {
        const at = mt + sec(r.start), d = sec(evTicks(r.e));
        if (r.e.r) { slOpen = null; continue; }
        if (r.e.sl) { if (slOpen) { slOpen.dur += d; if (!r.e.tie) slOpen = null; continue; } const n = { t: at, dur: d, kind: 'perc', accent: r.start === 0, m: mi }; out.push(n); slOpen = r.e.tie ? n : null; continue; }
        slOpen = null;
        for (const k of r.e.keys) {
          const midi = midiOf(k);
          if (open[midi]) { open[midi].dur += d; if (!r.e.tie) delete open[midi]; continue; }
          const n = { t: at, dur: d, kind: 'note', midi, m: mi }; out.push(n); if (r.e.tie) open[midi] = n;
        }
      }
    });
  });
  return out.sort((a, b) => a.t - b.t);
}
export const bar1Of = (score) => score.firstBar ?? (score.pickupTicks ? 1 : 0);

// Plays the sheet in step with any clock: call tick(t, scale, running) every frame with the song's timeline time (0 = bar 1).
export class SheetVoice {
  constructor(score) {
    const c = getCtx(); this.c = c;
    this.out = stereoGain(c); this.vol = 0.8; this.out.gain.value = this.vol;
    this._wire = () => { this._un?.(); this._un = connectRoute(this.out, routingOn() ? routeFor('sheet') : '1-2'); };
    this._wire(); window.addEventListener('br-routing', this._wire);
    this.setScore(score); this.schedT = null; this.live = [];
  }
  setScore(score) { const tm = tempoMap(score); const b1 = tm.measures[bar1Of(score)]?.t || 0; this.evs = soundEvents(score).map(e => ({ ...e, t: e.t - b1 })).filter(e => e.t > -60 && e.m >= (score.countIn || 0)); this.schedT = null; }
  setVol(v) { this.vol = v; this.out.gain.setTargetAtTime(v, this.c.currentTime, 0.015); }
  tick(t, scale = 1, running = true) {
    const c = this.c;
    if (!running || t == null) { if (this.schedT != null) this.cut(); return; }
    if (this.schedT == null || t < this.schedT - 0.3 || t > this.schedT + 0.6) { if (this.schedT != null) this.cut(); this.schedT = t - 0.01; }
    const until = t + 0.25 * scale; const now = c.currentTime;
    for (const e of this.evs) {
      if (e.t < this.schedT) continue; if (e.t >= until) break;
      const at = now + (e.t - t) / scale; if (at < now - 0.01) continue;
      const srcs = e.kind === 'perc' ? [playPerc(c, this.out, Math.max(now, at), e.accent)] : playTone(c, this.out, Math.max(now, at), e.midi, e.dur / scale);
      this.live.push(...srcs);
    }
    this.schedT = until;
    if (this.live.length > 200) this.live = this.live.slice(-120);
  }
  cut() { for (const s of this.live) try { s.stop(); } catch {} this.live = []; this.schedT = null; }
  dispose() { this.cut(); window.removeEventListener('br-routing', this._wire); this._un?.(); }
}

/* ---------------- playback ---------------- */
// per-measure tempo (m.bpm overrides from that measure on) → start second & seconds-per-quarter of every measure
export function tempoMap(score) {
  let bpm = +score.tempo || 100, t = 0; const out = [];
  score.measures.forEach((m, mi) => { if (+m.bpm) bpm = +m.bpm; const spq = 60 / bpm; out.push({ t, spq, bpm }); t += measureCap(score, mi) / TPQ * spq; });
  return { measures: out, total: t };
}
export function scoreEvents(score) {
  // flatten into timed notes (seconds), merging ties; returns {notes:[{t,dur,midi,m,s,i}], measureStarts:[sec]}
  const tm = tempoMap(score);
  const notes = []; const measureStarts = tm.measures.map(x => x.t);
  score.staves.forEach((_, s) => {
    const open = {};
    score.measures.forEach((m, mi) => {
      const { t: mt, spq } = tm.measures[mi]; const sec = (ticks) => ticks / TPQ * spq;
      for (const r of withStarts(m.staves[s])) {
        const at = mt + sec(r.start);
        if (!r.e.r && !r.e.sl) for (const k of r.e.keys) {
          const midi = midiOf(k);
          if (open[midi]) { open[midi].dur += sec(evTicks(r.e)); if (!r.e.tie) delete open[midi]; continue; }
          const n = { t: at, dur: sec(evTicks(r.e)), midi, m: mi, s, i: r.i };
          notes.push(n); if (r.e.tie) open[midi] = n;
        }
      }
    });
  });
  notes.sort((a, b) => a.t - b.t);
  return { notes, measureStarts, total: tm.total, tempo: tm };
}

// click times for the score's meter/tempo map: one per beat unit (accent on 1, x/8 compound groups get a medium click)
export function scoreClicks(score) {
  const tm = tempoMap(score); const out = [];
  score.measures.forEach((m, mi) => {
    const ts = timeSigOf(score, mi); const bt = 1920 / ts.unit; const cap = measureCap(score, mi);
    const compound = ts.unit === 8 && ts.beats % 3 === 0 && ts.beats > 3;
    const full = barTicks(score, mi); const skip = cap < full - 1 && mi === 0 ? full - cap : 0; // pickup bar: count its last beats
    for (let k = 0; k * bt < cap - 1e-6; k++) {
      const pos = skip + k * bt; const beat = Math.round(pos / bt);
      out.push({ t: tm.measures[mi].t + k * bt / TPQ * tm.measures[mi].spq, accent: beat === 0, level: beat === 0 ? 1 : compound && beat % 3 === 0 ? 0.85 : 0.6, m: mi });
    }
  });
  return out;
}

// opts: { clickVol, sheetVol, backing: { buffer, bar1: measure index of bar 1, offset: file second of bar 1, from: first measure the backing may sound, vol } }
export function playScore(ctx, score, fromMeasure = 0, onPos, opts = {}) {
  const { notes, measureStarts, total } = scoreEvents(score);
  const tempoMapCache = tempoMap(score);
  // from the top, start a little before the sheet so the backing's click bar(s) and the spoken section name before them are heard
  const t0 = (measureStarts[fromMeasure] || 0) - (fromMeasure === 0 ? Math.max(0, +opts.leadIn || 0) : 0);
  const out = ctx.createGain(); out.gain.value = 0.25; out.connect(stereoOut());
  const start = ctx.currentTime + 0.12;
  const srcs = [];
  const unr = []; const routed = (k, v) => { const g = stereoGain(ctx); g.gain.value = v; const w = { k, g, un: connectRoute(g, routingOn() ? routeFor(k) : '1-2') }; unr.push(w); return g; };
  const rewire = () => { for (const w of unr) { w.un(); w.un = connectRoute(w.g, routingOn() ? routeFor(w.k) : '1-2'); } };
  window.addEventListener('br-routing', rewire);
  const sheetOut = routed('sheet', opts.sheetVol ?? 0.8);
  for (const e of soundEvents(score)) {
    if (e.t < t0 - 0.001) continue;
    const at = start + e.t - t0;
    if (e.kind === 'perc') srcs.push(playPerc(ctx, sheetOut, at, e.accent)); else srcs.push(...playTone(ctx, sheetOut, at, e.midi, e.dur));
  }
  let clickOut = null, bkOut = null;
  {
    clickOut = routed('click', opts.clickVol ?? 0.9);
    for (const c of scoreClicks(score)) if (c.t >= t0 - 0.001) scheduleClick(ctx, clickOut, start + c.t - t0, c.accent, c.level);
  }
  // audio files aligned so bar 1 of the sheet = "Ô 1 bắt đầu lúc" in the file (backing, or an uploaded Count file)
  const fileTrack = (tr, route) => {
    if (!tr?.buffer) return null; const bar1 = measureStarts[tr.bar1 || 0] || 0;
    let S = t0 < 0 ? t0 : Math.max(t0, measureStarts[tr.from || 0] || 0); let fileT = (+tr.offset || 0) + (S - bar1);
    if (fileT < 0) { S -= fileT; fileT = 0; }
    if (fileT >= tr.buffer.duration) return null;
    const g = routed(route, tr.vol ?? 0.9); const src = ctx.createBufferSource(); src.buffer = tr.buffer; src.connect(g); src.start(start + S - t0, fileT); srcs.push(src); return g;
  };
  bkOut = fileTrack(opts.backing, 'backing');
  let countOut = fileTrack(opts.countFile, 'count');
  if (!countOut && opts.count?.cues?.length) { // app-generated Count (section names + numbers), aligned on bar 1 of the sheet
    countOut = routed('count', opts.count.vol ?? 1); const b1 = measureStarts[opts.count.bar1 || 0] || 0;
    for (const q of opts.count.cues) { const st = b1 + q.t; if (st < t0 - 0.001) continue; const src = playCue(ctx, countOut, opts.count.lib[q.key], start + st - t0, q.slot, q.kind || (/^\d$/.test(q.key) ? 'num' : 'word')); if (src) srcs.push(src); }
  }
  const setVol = (k, v) => { const g = { click: clickOut, backing: bkOut, sheet: sheetOut, count: countOut }[k]; if (g) g.gain.setTargetAtTime(v, ctx.currentTime, 0.015); };
  let raf = 0, stopped = false;
  const tick = () => {
    if (stopped) return;
    const pos = ctx.currentTime - start + t0;
    const mi = (() => { let m = 0; while (m + 1 < measureStarts.length && measureStarts[m + 1] <= pos) m++; return m; })(); const tmm = tempoMapCache.measures[mi];
    if (pos > total + 0.2) { stop(); onPos && onPos(null); return; }
    let m = 0; while (m + 1 < measureStarts.length && measureStarts[m + 1] <= pos) m++;
    const playingNote = [...notes].reverse().find(n => n.t <= pos && n.t + n.dur > pos);
    onPos && onPos({ pos, m, note: playingNote, tick: tmm ? (pos - tmm.t) / tmm.spq * TPQ : 0 });
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  function stop() { stopped = true; cancelAnimationFrame(raf); srcs.forEach(s => { try { s.stop(); } catch {} }); try { out.disconnect(); } catch {} window.removeEventListener('br-routing', rewire); unr.forEach(w => w.un()); }
  return { stop, setVol, start, t0 };
}

/* ---------------- MusicXML export ---------------- */
const TYPE = { w: 'whole', h: 'half', q: 'quarter', '8': 'eighth', '16': '16th', '32': '32nd' };
const xesc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function harmonyXml(ch) {
  const m = /^([A-G])([#b]?)(.*?)(?:\/([A-G])([#b]?))?$/.exec(ch.trim());
  if (!m) return `<direction placement="above"><direction-type><words>${xesc(ch)}</words></direction-type></direction>`;
  const alt = (x) => x === '#' ? '<root-alter>1</root-alter>' : x === 'b' ? '<root-alter>-1</root-alter>' : '';
  const q = m[3] || '';
  const kind = /^(m|min|-)(?!aj)/.test(q) ? 'minor' : /dim|°/.test(q) ? 'diminished' : /aug|\+/.test(q) ? 'augmented' : /sus/.test(q) ? 'suspended-fourth' : /^7/.test(q) ? 'dominant' : 'major';
  return `<harmony><root><root-step>${m[1]}</root-step>${alt(m[2])}</root><kind text="${xesc(q)}">${kind}</kind>${m[4] ? `<bass><bass-step>${m[4]}</bass-step>${m[5] === '#' ? '<bass-alter>1</bass-alter>' : m[5] === 'b' ? '<bass-alter>-1</bass-alter>' : ''}</bass>` : ''}</harmony>`;
}
export function toMusicXML(score) {
  const ts = timeSigOf(score);
  const parts = score.staves.map((st, s) => `<score-part id="P${s + 1}"><part-name>${xesc(st.name || 'Staff ' + (s + 1))}</part-name></score-part>`).join('');
  const body = score.staves.map((st, s) => {
    const clef = { treble: ['G', 2], bass: ['F', 4], alto: ['C', 3] }[st.clef || 'treble'];
    const tieOpen = new Set();
    const ms = score.measures.map((m, mi) => {
      let x = `<measure number="${score.pickupTicks ? mi : mi + 1}"${mi === 0 && score.pickupTicks ? ' implicit="yes"' : ''}>`;
      if (mi === 0) x += `<attributes><divisions>${TPQ}</divisions><key><fifths>${score.keyFifths || 0}</fifths></key><time><beats>${ts.beats}</beats><beat-type>${ts.unit}</beat-type></time><clef><sign>${clef[0]}</sign><line>${clef[1]}</line></clef></attributes>` +
        (s === 0 ? `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${score.tempo || 100}</per-minute></metronome></direction-type><sound tempo="${score.tempo || 100}"/></direction>` : '');
      if (s === 0 && mi > 0 && +m.bpm) x += `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${+m.bpm}</per-minute></metronome></direction-type><sound tempo="${+m.bpm}"/></direction>`;
      if (mi > 0 && m.ts && m.ts !== (score.measures[mi - 1].ts || score.timeSig)) { const t2 = timeSigOf(score, mi); x += `<attributes><time><beats>${t2.beats}</beats><beat-type>${t2.unit}</beat-type></time></attributes>`; }
      for (const e of m.staves[s]) {
        if (e.ch) x += harmonyXml(e.ch);
        if (e.txt) x += `<direction placement="above"><direction-type><words>${xesc(e.txt)}</words></direction-type></direction>`;
        const keys = e.r ? [null] : e.keys;
        keys.forEach((k, j) => {
          x += '<note>' + (j ? '<chord/>' : '');
          x += k ? `<pitch><step>${k.s}</step>${k.a ? `<alter>${k.a}</alter>` : ''}<octave>${k.o}</octave></pitch>` : '<rest/>';
          x += `<duration>${evTicks(e)}</duration>`;
          const kid = k ? (e.sl ? 'sl' : midiOf(k)) : null; const stopT = k && tieOpen.has(kid);
          if (stopT) x += '<tie type="stop"/>';
          if (e.tie && k) x += '<tie type="start"/>';
          x += `<type>${TYPE[e.d]}</type>` + '<dot/>'.repeat(e.dots || 0);
          if (e.sl) x += '<stem>up</stem><notehead>slash</notehead>';
          const nots = [];
          if (stopT) nots.push('<tied type="stop"/>');
          if (e.tie && k) nots.push('<tied type="start"/>');
          const arts = (e.art || []).map(a => ({ 'a.': '<staccato/>', 'a>': '<accent/>', 'a-': '<tenuto/>' }[a])).filter(Boolean);
          if (arts.length) nots.push(`<articulations>${arts.join('')}</articulations>`);
          if ((e.art || []).includes('a@a')) nots.push('<fermata/>');
          if (nots.length && !j) x += `<notations>${nots.join('')}</notations>`;
          if (e.ly && !j && k) x += `<lyric><text>${xesc(e.ly)}</text></lyric>`;
          x += '</note>';
          if (k) { if (e.tie) tieOpen.add(kid); else tieOpen.delete(kid); }
        });
        if (e.r) tieOpen.clear();
      }
      return x + '</measure>';
    }).join('');
    return `<part id="P${s + 1}">${ms}</part>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0"><work><work-title>${xesc(score.title || '')}</work-title></work><identification><creator type="composer">${xesc(score.composer || '')}</creator></identification><part-list>${parts}</part-list>${body}</score-partwise>`;
}


/* ---------------- Lead sheet from the chord chart ----------------
   One slash per beat (split where a chord changes inside the beat, down to 0.25 beat), chord symbols above,
   section names + tempo/meter changes as text, optional count-in bars before the song (or before the pickup). */
const KEY_FIFTHS = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7,
  Am: 0, Em: 1, Bm: 2, 'F#m': 3, 'C#m': 4, 'G#m': 5, 'D#m': 6, 'A#m': 7, Dm: -1, Gm: -2, Cm: -3, Fm: -4, Bbm: -5, Ebm: -6, Abm: -7 };
export function keyFifthsOf(key) { const k = String(key || '').trim().split(/[\s/]/)[0].replace('♭', 'b').replace('♯', '#'); return KEY_FIFTHS[k] ?? KEY_FIFTHS[k.replace(/min$|minor$/i, 'm')] ?? 0; }
export function chartToScore(song, { countIn = 0 } = {}) {
  const tl = buildTimeline(song);
  if (tl.noTempo || !tl.bars.length) throw new Error('Bài chưa có chord chart theo ô nhịp + BPM');
  const ts0 = `${tl.first.ts.beats}/${tl.first.ts.unit}`;
  const sc = { v: 1, title: song.title || '', composer: song.artist || '', tempo: tl.first.bpm, timeSig: ts0, keyFifths: keyFifthsOf(song.key),
    pickupTicks: 0, staves: [{ name: '', clef: 'treble' }], measures: [], fromChart: true, countIn: Math.max(0, +countIn || 0) };
  const EPS = 1e-4;
  const onGrid = (x) => Math.abs(x - Math.round(x)) < 1e-3; // on a beat (in beat units)
  // a chord that starts or ends off the beat is a rhythm figure → its slashes are tied; a chord held for whole beats from a beat shows plain repeated slashes
  const chords = tl.chords.map(c => { const b = c.t >= 0 ? (tl.bars.find(x => c.t >= x.t - EPS && c.t < x.t + x.dur - EPS) || tl.bars[0]) : tl.pickup;
    const at = (c.t - b.t) / b.beatDur; const pickShift = b.pickup ? (b.full - b.beats) : 0;
    return { ...c, sync: !onGrid(at + pickShift) || !onGrid(at + pickShift + c.beats) }; });
  const chordAt = (t) => chords.find(c => t >= c.t - EPS && t < c.t + c.dur - EPS);
  let lastEv = null;
  // one bar of slashes: cut at every beat and every chord change; ties carry a chord across a cut when it is a rhythm figure
  const slashBar = (bar, text, withChords = true) => {
    const beats = bar.beats ?? bar.full, unit = bar.unit, uT = 1920 / unit, bd = bar.beatDur;
    const shift = bar.pickup ? bar.full - beats : 0; // pickup bar: beats counted from the end of a full bar
    const cuts = new Set([0]);
    const step = unit === 8 && bar.full % 3 === 0 ? 3 : 1; // compound meter: slashes per dotted quarter
    for (let k = step; k < beats + shift; k += step) if (k - shift > EPS) cuts.add(k - shift);
    if (withChords) for (const c of chords) { const x = (c.t - bar.t) / bd; if (x > EPS && x < beats - EPS) cuts.add(Math.round(x * 4) / 4); }
    const pts = [...cuts].sort((a, b) => a - b); pts.push(beats);
    const evs = [];
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k], len = Math.round((pts[k + 1] - a) * uT);
      const T = bar.t + a * bd; const c = withChords ? chordAt(T) : null;
      const attack = c && Math.abs(c.t - T) < EPS * 10;
      if (c && isRest(c.c)) { decompose(len).forEach(d => evs.push({ r: true, ...d })); lastEv = null; continue; } // L = lặng
      if (c && !attack && c.sync && lastEv) lastEv.tie = true; // continue the held syncopated chord
      decompose(len).forEach((d, j) => {
        if (j > 0 && c) evs[evs.length - 1].tie = true;
        const e = { ...d, sl: true, keys: [{ s: 'B', o: 4 }], ...(j === 0 && attack ? { ch: c.c } : {}) };
        evs.push(e); lastEv = e;
      });
    }
    if (text && evs[0]) evs[0].txt = text;
    return evs;
  };
  const tsStr = (b) => `${b.full}/${b.unit}`;
  const fb = tl.bars[0];
  for (let i = 0; i < sc.countIn; i++) { sc.measures.push({ ts: tsStr(fb) === ts0 ? undefined : tsStr(fb), staves: [slashBar({ ...fb, t: -1e9, pickup: false }, i === 0 ? `Count-in ${sc.countIn} ô` : '', false)] }); lastEv = null; }
  if (tl.pickup) {
    const pb = tl.pickup; const beats = pb.beats ?? Math.round(-pb.t / fb.beatDur * 4) / 4;
    sc.measures.push({ cap: beats * (1920 / fb.unit), staves: [slashBar({ ...pb, beats, unit: fb.unit, full: fb.full, beatDur: fb.beatDur }, 'Lấy đà')] });
  }
  sc.firstBar = sc.measures.length;
  let prevBpm = tl.first.bpm;
  const qOf = (b) => Math.round(60 / (b.beatDur * b.unit / 4) * 1000) / 1000; // score tempo is quarter notes per minute
  sc.tempo = qOf(fb); let prevQ = sc.tempo;
  for (const b of tl.bars) {
    const sec = tl.sections.find(x => x.startBar === b.n);
    let text = sec?.name ? `[${sec.name}]` : '';
    const m = { staves: null, ...(sec ? { sec: true } : {}) };
    if (b.bpm !== prevBpm) { text += (text ? ' ' : '') + (isCompound({ beats: b.full, unit: b.unit }) ? `♩.=${Math.round(qOf(b) / 1.5)}` : `${b.unit === 8 ? '♪' : '♩'}=${b.bpm}`); prevBpm = b.bpm; }
    if (Math.abs(qOf(b) - prevQ) > 1e-6) { m.bpm = qOf(b); prevQ = m.bpm; }
    m.staves = [slashBar(b, text)];
    if (tsStr(b) !== ts0) m.ts = tsStr(b);
    if (b.beats !== b.full) m.cap = b.beats * (1920 / b.unit);
    sc.measures.push(m);
  }
  return sc;
}
