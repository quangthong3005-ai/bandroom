// Shared helpers: read/normalize library.json and rebuild the `files` map (size + sha1) the app syncs from.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUB = path.join(ROOT, 'public');
export const CONTENT = path.join(PUB, 'content');
export const LIB = path.join(CONTENT, 'library.json');
// Backing + Count gốc (WAV 24-bit…) chỉ nằm trên máy leader, không đưa lên GitHub
export const MEDIA = process.env.BANDROOM_MEDIA ? path.resolve(process.env.BANDROOM_MEDIA) : path.join(ROOT, 'media');

export function slugify(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'song';
}

export async function readLibrary() {
  try { return JSON.parse(await fsp.readFile(LIB, 'utf8')); }
  catch { return { schema: 1, band: 'Band của tôi', version: '', songs: [], setlists: [], files: {} }; }
}

const hashCache = new Map(); // abs path -> {mtimeMs,size,hash}
async function sha1(abs) {
  const st = await fsp.stat(abs);
  const c = hashCache.get(abs);
  if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c;
  const hash = await new Promise((res, rej) => {
    const h = crypto.createHash('sha1');
    fs.createReadStream(abs).on('data', d => h.update(d)).on('end', () => res(h.digest('hex').slice(0, 16))).on('error', rej);
  });
  const v = { mtimeMs: st.mtimeMs, size: st.size, hash };
  hashCache.set(abs, v);
  return v;
}

function normChart(c) {
  if (!c || !(c.sections || []).length && !c.pickup) return undefined;
  return {
    pickup: Math.max(0, +c.pickup || 0),
    pickupChords: (c.pickupChords || []).filter(x => x && x.c).map(x => ({ c: String(x.c), beats: +x.beats || 1 })),
    sections: (c.sections || []).map(sec => ({ name: sec.name || '', bars: +sec.bars || 0, ...(/^\d+\/\d+$/.test(sec.timeSig || '') ? { timeSig: sec.timeSig } : {}), ...(+sec.bpm > 0 ? { bpm: Math.round(+sec.bpm * 100) / 100 } : {}), ...(typeof sec.say === 'string' && sec.say.trim() ? { say: sec.say.trim().slice(0, 40) } : {}), chords: (sec.chords || []).filter(x => x && x.c).map(x => ({ c: String(x.c), beats: +x.beats || 1 })) })),
  };
}

function normTracks(t) {
  const out = {};
  for (const k of ['backing', 'count']) {
    const x = t?.[k]; if (!x || !x.file) continue;
    out[k] = { file: String(x.file), name: x.name || x.file, fmt: x.fmt || '', sr: +x.sr || 0, ch: +x.ch || 0, bits: +x.bits || 0, dur: +x.dur || 0, size: +x.size || 0, v: x.v || '' };
  }
  return Object.keys(out).length ? out : undefined;
}

export function normalize(lib) {
  lib.schema = 1;
  lib.songs = (lib.songs || []).map(s => ({
    id: s.id, title: s.title || 'Chưa đặt tên', artist: s.artist || '', key: s.key || '',
    bpm: s.bpm ? Math.round(+s.bpm * 100) / 100 : 0, timeSig: s.timeSig || '4/4', ...(['dq', '8'].includes(s.bpmUnit) ? { bpmUnit: s.bpmUnit } : {}), offset: +s.offset || 0, preroll: Math.max(0, Math.round(+s.preroll || 0)), countIn: Math.max(0, Math.min(16, Math.round(+s.countIn || 0))),
    notes: s.notes || '',
    ...(typeof s.lyrics === 'string' && s.lyrics.trim() ? { lyrics: s.lyrics.replace(/\r/g, '').slice(0, 20000) } : {}),
    markers: (s.markers || []).filter(m => m && m.label != null && isFinite(m.t)).map(m => ({ t: +m.t, label: String(m.label) })).sort((a, b) => a.t - b.t),
    sheets: (s.sheets || []).map(x => ({ file: x.file, type: x.type || (/\.pdf$/i.test(x.file) ? 'pdf' : /\.json$/i.test(x.file) ? 'score' : 'image'), ...(x.title ? { title: x.title } : {}) })),
    chart: normChart(s.chart),
    stems: (s.stems || []).map(x => ({ name: x.name, label: x.label || x.name, file: x.file, duration: +x.duration || 0 })),
    tracks: normTracks(s.tracks),
    durationManual: +s.durationManual || 0,
    duration: 0,
    updatedAt: s.updatedAt || new Date().toISOString(),
  }));
  for (const s of lib.songs) s.duration = Math.round(Math.max(0, ...s.stems.map(x => x.duration), +s.tracks?.backing?.dur || 0, +s.durationManual || 0) * 100) / 100;
  lib.setlists = (lib.setlists || []).map(sl => ({
    id: sl.id, name: sl.name || 'Setlist', date: sl.date || '', time: sl.time || '', venue: sl.venue || '', notes: sl.notes || '',
    items: (sl.items || []).map(it => it.type === 'break' ? { type: 'break', label: it.label ?? '', bars: Math.max(0, +it.bars || 0), ...(/^\d+\/\d+$/.test(it.timeSig || '') ? { timeSig: it.timeSig } : {}), ...(+it.bpm > 0 ? { bpm: +it.bpm } : {}), click: it.click !== false } : { songId: it.songId, key: it.key || '', note: it.note || '' }),
  }));
  return lib;
}

export async function rebuild(lib) {
  normalize(lib);
  const files = {};
  const missing = [];
  const refs = lib.songs.flatMap(s => [...s.sheets.map(x => x.file), ...s.stems.map(x => x.file)]);
  for (const rel of refs) {
    const abs = path.join(CONTENT, rel);
    try { const h = await sha1(abs); files[rel] = { size: h.size, hash: h.hash }; }
    catch { missing.push(rel); }
  }
  // drop references to files that no longer exist
  for (const s of lib.songs) {
    s.sheets = s.sheets.filter(x => files[x.file]);
    s.stems = s.stems.filter(x => files[x.file]);
  }
  lib.files = files;
  lib.version = new Date().toISOString();
  return { lib, missing };
}

export async function writeLibrary(lib) {
  await fsp.mkdir(CONTENT, { recursive: true });
  const tmp = LIB + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(lib, null, 2));
  await fsp.rename(tmp, LIB);
}

// CLI: node tools/library.mjs  -> recompute hashes after editing files by hand
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { lib, missing } = await rebuild(await readLibrary());
  await writeLibrary(lib);
  const total = Object.values(lib.files).reduce((n, f) => n + f.size, 0);
  console.log(`library.json: ${lib.songs.length} bài, ${lib.setlists.length} setlist, ${Object.keys(lib.files).length} file, ${(total / 1e6).toFixed(1)} MB`);
  if (missing.length) console.log('Thiếu file (đã bỏ khỏi thư viện):\n  ' + missing.join('\n  '));
}
