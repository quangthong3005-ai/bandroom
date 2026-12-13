// Music theory + song timing helpers shared by app and admin.
export function parseTimeSig(ts) {
  const m = String(ts || '4/4').match(/(\d+)\s*\/\s*(\d+)/);
  return m ? { beats: +m[1], unit: +m[2] } : { beats: 4, unit: 4 };
}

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

// Transpose a chord symbol like "F#m7b5/C#" by n semitones
export function transposeChord(chord, n, targetKey) {
  if (!n || !chord) return chord;
  const preferFlat = targetKey ? FLAT_KEYS.has(keyRoot(targetKey)?.name) || /b/.test(keyRoot(targetKey)?.root || '') : false;
  return chord.replace(/(^|\/)([A-G][#b]?)/g, (m, pre, root) => pre + spell(pitchClass(root) + n, preferFlat));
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
  const beat = song.bpm ? 60 / song.bpm : 0;
  const offset = +song.offset || 0;
  return {
    bpb: ts.beats, beat, offset,
    toBeat: (t) => beat ? (t - offset) / beat : 0,
    toTime: (b) => offset + b * beat,
    barToTime: (bar) => offset + (bar - 1) * ts.beats * beat,
  };
}

// Markers (for jump/loop) derived from chart sections; fallback to legacy song.markers
export function songMarkers(song) {
  if (song.chart?.sections?.length && song.bpm) {
    const L = chartLayout(song.chart, song.timeSig); const T = timing(song);
    return L.sections.map(s => ({ t: Math.max(0, T.toTime(s.start)), label: s.name, startBar: s.startBar, endBar: s.endBar }));
  }
  return (song.markers || []).slice().sort((a, b) => a.t - b.t);
}

export const fmtT = (s) => { s = Math.max(0, s || 0); const m = Math.floor(s / 60), r = Math.floor(s % 60); return m + ':' + String(r).padStart(2, '0'); };
