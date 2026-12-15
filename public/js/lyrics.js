// Song lyrics: plain text with [Section] headers. "|" (or a line break) starts the next bar, so lyrics can sit under the right bars.
//   [Verse 1]
//   Holding me back | gravity's holding me back
//   I want you to | hold out the palm of your hand
// An empty segment ("||") is a bar with no words.
import { buildTimeline } from './theory.js';

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const base = (s) => norm(String(s || '').replace(/\s*\d+\s*$/, '')); // "Verse 2" ~ "Verse"

export function parseLyrics(text) {
  const out = []; let cur = null;
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const h = /^\s*\[([^\]]+)\]\s*$/.exec(raw);
    if (h) { cur = { name: h[1].trim(), lines: [], bars: [] }; out.push(cur); continue; }
    if (!cur) { cur = { name: '', lines: [], bars: [] }; out.push(cur); }
    if (!raw.trim()) { cur.lines.push(''); continue; }
    cur.lines.push(raw.replace(/\s*\|\s*/g, ' ').replace(/\s+/g, ' ').trim());
    for (const seg of raw.replace(/\|\s*$/, '').split('|')) cur.bars.push(seg.trim() || null);
  }
  for (const s of out) while (s.lines.length && !s.lines.at(-1)) s.lines.pop();
  return out.filter(s => s.name || s.lines.length);
}
export const hasBarMarks = (text) => /\|/.test(text || '');

// bar number (1-based, chart numbering) → words, matched section by section ("Chorus" lyrics go to the next Chorus in the chart)
export function lyricBars(song) {
  const blocks = parseLyrics(song.lyrics); const map = {};
  if (!blocks.length || !song.chart?.sections?.length) return map;
  const tl = buildTimeline(song); const secs = tl.sections;
  if (!blocks.some(b => b.name)) { let n = 1; for (const w of blocks.flatMap(b => b.bars)) { if (w) map[n] = w; n++; } return map; }
  let from = 0;
  for (const b of blocks) {
    if (!b.bars.length) { const k = secs.findIndex((s, i) => i >= from && (norm(s.name) === norm(b.name) || base(s.name) === base(b.name))); if (k >= 0) from = k + 1; continue; }
    let k = secs.findIndex((s, i) => i >= from && norm(s.name) === norm(b.name));
    if (k < 0) k = secs.findIndex((s, i) => i >= from && base(s.name) === base(b.name));
    if (k < 0) continue;
    const S = secs[k]; from = k + 1;
    b.bars.forEach((w, j) => { if (w) map[S.startBar + j] = w; });
  }
  return map;
}
