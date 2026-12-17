// Shared helpers: read/normalize library.json and rebuild the `files` map (size + sha1) the app syncs from.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { songEstimate } from '../public/js/theory.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUB = path.join(ROOT, 'public');
// BANDROOM_CONTENT: another content folder (tests with a generated library); default public/content
export const CONTENT = process.env.BANDROOM_CONTENT ? path.resolve(process.env.BANDROOM_CONTENT) : path.join(PUB, 'content');
export const LIB = path.join(CONTENT, 'library.json');
// Published for the member app (schema 2): a light index of every song + one detail file per song, fetched on demand.
// library.json stays the complete library (Admin's own storage, and what app versions before the split download).
export const INDEX = path.join(CONTENT, 'index.json');
export const DETAIL = 'songs/{id}/song.json';
const detailRel = (id) => DETAIL.replace('{id}', id);
const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,80}$/i;
// Backing + Count gốc (WAV 24-bit…) chỉ nằm trên máy leader, không đưa lên GitHub
export const MEDIA = process.env.BANDROOM_MEDIA ? path.resolve(process.env.BANDROOM_MEDIA) : path.join(ROOT, 'media');

export function slugify(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'song';
}

// Parsed library kept in memory (re-read only when library.json changed on disk, e.g. git pull or a hand edit).
// Callers get the shared object and may mutate it; writeLibrary() stores it back.
let cache = null; // { mtimeMs, size, lib }
export async function readLibrary() {
  let st = null; try { st = await fsp.stat(LIB); } catch {}
  if (!st) { if (!cache || cache.mtimeMs) cache = { mtimeMs: 0, size: 0, lib: { schema: 1, band: 'Band của tôi', version: '', songs: [], setlists: [], files: {} } }; return cache.lib; }
  if (cache && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.lib;
  try { cache = { mtimeMs: st.mtimeMs, size: st.size, lib: JSON.parse(await fsp.readFile(LIB, 'utf8')) }; }
  catch { cache = { mtimeMs: st.mtimeMs, size: st.size, lib: { schema: 1, band: 'Band của tôi', version: '', songs: [], setlists: [], files: {} } }; }
  return cache.lib;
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

export function normalizeSong(s) {
  const n = ({
    id: s.id, title: s.title || 'Chưa đặt tên', artist: s.artist || '', key: s.key || '',
    bpm: s.bpm ? Math.round(+s.bpm * 100) / 100 : 0, timeSig: s.timeSig || '4/4', offset: +s.offset || 0, preroll: Math.max(0, Math.round(+s.preroll || 0)), countIn: Math.max(0, Math.min(16, Math.round(+s.countIn || 0))),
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
  });
  n.duration = Math.round(Math.max(0, ...n.stems.map(x => x.duration), +n.tracks?.backing?.dur || 0, +n.durationManual || 0) * 100) / 100;
  return n;
}
export function normalizeSetlist(sl) {
  return ({
    id: sl.id, name: sl.name || 'Setlist', date: sl.date || '', time: sl.time || '', venue: sl.venue || '', notes: sl.notes || '',
    items: (sl.items || []).map(it => it.type === 'break' ? { type: 'break', label: it.label ?? '', bars: Math.max(0, +it.bars || 0), ...(/^\d+\/\d+$/.test(it.timeSig || '') ? { timeSig: it.timeSig } : {}), ...(+it.bpm > 0 ? { bpm: +it.bpm } : {}), click: it.click !== false } : { songId: it.songId, key: it.key || '', note: it.note || '' }),
  });
}
export function normalize(lib) {
  lib.schema = 1;
  lib.songs = (lib.songs || []).map(normalizeSong);
  lib.setlists = (lib.setlists || []).map(normalizeSetlist);
  return lib;
}

const songRefs = (s) => [...(s.sheets || []).map(x => x.file), ...(s.stems || []).map(x => x.file)];
async function hashRefs(refs, files, missing) {
  for (const rel of new Set(refs)) {
    if (files[rel] || missing.includes(rel)) continue;
    try { const h = await sha1(path.join(CONTENT, rel)); files[rel] = { size: h.size, hash: h.hash }; }
    catch { missing.push(rel); }
  }
}
const dropMissing = (s, files) => { s.sheets = s.sheets.filter(x => files[x.file]); s.stems = s.stems.filter(x => files[x.file]); };
const newVersion = (prev) => { let v = new Date().toISOString(); if (v <= (prev || '')) v = new Date(Date.parse(prev) + 1).toISOString(); return v; };

export async function rebuild(lib) {
  normalize(lib);
  const files = {};
  const missing = [];
  await hashRefs(lib.songs.flatMap(songRefs), files, missing);
  for (const s of lib.songs) dropMissing(s, files); // drop references to files that no longer exist
  lib.files = files;
  lib.version = newVersion(lib.version);
  return { lib, missing };
}

/** Incremental rebuild after an edit: only the given songs (ids) are normalized and their files hashed again. */
export async function rebuildSongs(lib, ids) {
  const want = new Set(ids);
  lib.schema = 1;
  lib.songs = (lib.songs || []).map(s => (want.has(s.id) ? normalizeSong(s) : s));
  lib.setlists = (lib.setlists || []).map(normalizeSetlist);
  const files = { ...(lib.files || {}) }; const missing = [];
  const changed = lib.songs.filter(s => want.has(s.id));
  for (const s of changed) for (const r of songRefs(s)) delete files[r]; // re-hash: a file may have been replaced
  await hashRefs(changed.flatMap(songRefs), files, missing);
  for (const s of changed) dropMissing(s, files);
  const live = new Set(lib.songs.flatMap(songRefs));
  for (const k of Object.keys(files)) if (!live.has(k)) delete files[k];
  lib.files = files;
  lib.version = newVersion(lib.version);
  return { lib, missing, songs: changed };
}

/* ---------- split publish: index.json + songs/<id>/song.json ---------- */
const sha = (str) => crypto.createHash('sha1').update(str).digest('hex').slice(0, 12);
const round2 = (x) => Math.round((+x || 0) * 100) / 100;
// what a list row / setlist card / offline badge needs; the chart, lyrics, markers and notes stay in the detail file
export function liteSong(s, h) {
  let e = { sec: 0, src: '', chart: 0 }; try { e = songEstimate(s); } catch {}
  const o = { id: s.id, title: s.title, artist: s.artist, key: s.key, bpm: s.bpm, timeSig: s.timeSig, duration: s.duration || 0, h, est: [round2(e.sec), e.src || '', round2(e.chart)] };
  for (const k of ['offset', 'preroll', 'countIn', 'durationManual']) if (+s[k]) o[k] = s[k];
  if (s.sheets?.length) o.sheets = s.sheets;
  if (s.stems?.length) o.stems = s.stems;
  if (s.tracks) o.tracks = s.tracks;
  if (s.chart?.sections?.length) o.hasChart = 1;
  if (s.lyrics) o.hasLyrics = 1;
  return o;
}
const collator = new Intl.Collator('vi');
const liteMemo = new WeakMap(); // song object -> { json, h, lite } (songs not touched by an edit keep their object)
let written = null; // id -> hash of the detail file on disk
async function loadWritten() {
  written = new Map();
  try { const idx = JSON.parse(await fsp.readFile(INDEX, 'utf8')); for (const s of idx.songs || []) if (s.h && fs.existsSync(path.join(CONTENT, detailRel(s.id)))) written.set(s.id, s.h); } catch {}
}
export function buildIndex(lib) {
  const details = [];
  const songs = (lib.songs || []).map(s => {
    let m = liteMemo.get(s);
    if (!m) { const json = JSON.stringify(s); const h = sha(json); m = { json, h, lite: SAFE_ID.test(s.id || '') ? liteSong(s, h) : s }; liteMemo.set(s, m); }
    if (m.lite !== s) details.push({ id: s.id, h: m.h, json: m.json });
    return m.lite; // odd ids (never from the app/admin): the whole song stays inline, no detail file
  });
  songs.sort((a, b) => collator.compare(a.title || '', b.title || '')); // the app's list order: no sorting work on the phone
  const { songs: _s, ...rest } = lib;
  return { index: { ...rest, index: 2, detail: DETAIL, songs }, details };
}
async function writeAtomic(file, data) { const tmp = file + '.' + process.pid + '.tmp'; await fsp.writeFile(tmp, data); await fsp.rename(tmp, file); }

let writing = Promise.resolve();
export function writeLibrary(lib, { full = true } = {}) {
  // serialized: two quick saves never interleave their files
  const job = writing.then(async () => {
    await fsp.mkdir(CONTENT, { recursive: true });
    if (!written) await loadWritten();
    const { index, details } = buildIndex(lib);
    let n = 0;
    for (const d of details) {
      if (written.get(d.id) === d.h) continue;
      const f = path.join(CONTENT, detailRel(d.id));
      await fsp.mkdir(path.dirname(f), { recursive: true });
      await writeAtomic(f, d.json); written.set(d.id, d.h); n++;
    }
    const ids = new Set(details.map(d => d.id));
    for (const id of [...written.keys()]) if (!ids.has(id)) { // song deleted: its detail file goes too
      written.delete(id);
      const f = path.join(CONTENT, detailRel(id)); await fsp.unlink(f).catch(() => {});
      await fsp.rmdir(path.dirname(f)).catch(() => {}); // only if now empty
    }
    await writeAtomic(INDEX, JSON.stringify(index));
    if (full) {
      await writeAtomic(LIB, JSON.stringify(lib, null, 2));
      const st = await fsp.stat(LIB); cache = { mtimeMs: st.mtimeMs, size: st.size, lib };
    }
    return { details: n };
  });
  writing = job.catch(() => {});
  return job;
}

// CLI: node tools/library.mjs  -> recompute hashes after editing files by hand
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { lib, missing } = await rebuild(await readLibrary());
  await writeLibrary(lib);
  const total = Object.values(lib.files).reduce((n, f) => n + f.size, 0);
  console.log(`library.json + index.json: ${lib.songs.length} bài, ${lib.setlists.length} setlist, ${Object.keys(lib.files).length} file, ${(total / 1e6).toFixed(1)} MB`);
  if (missing.length) console.log('Thiếu file (đã bỏ khỏi thư viện):\n  ' + missing.join('\n  '));
}
