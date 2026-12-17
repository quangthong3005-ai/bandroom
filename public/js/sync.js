// Library + offline file sync (Cache Storage), prefs.
// Library = light index (content/index.json: every song's list fields + content hash `h`) kept in IndexedDB, plus one
// detail file per song (chart, lyrics, markers…) fetched on demand and cached in IndexedDB by hash. Only changed songs
// are downloaded again. Older publishes (a single content/library.json) still work: they are split here on the phone.
import { songEstimate } from './theory.js';

const CFG = window.BANDROOM_CONFIG || {};
const BASE = (CFG.contentBase || 'content/').replace(/\/?$/, '/');
const CACHE = 'bandroom-content-v1';
const LS = {
  lib: 'br.library', index: 'br.fileIndex', lastSync: 'br.lastSync', prefs: 'br.prefs', recent: 'br.recent',
};

export const bus = new EventTarget();
const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));

/* ---------- prefs ---------- */
const defaultPrefs = { role: '', downloadStems: true, darkSheet: false, lowMem: false, countInBars: 1, clickVol: 0.8, flash: true };
export function getPrefs() {
  try { return { ...defaultPrefs, ...JSON.parse(localStorage.getItem(LS.prefs) || '{}') }; } catch { return { ...defaultPrefs }; }
}
export function setPrefs(p) {
  const n = { ...getPrefs(), ...p };
  localStorage.setItem(LS.prefs, JSON.stringify(n));
  localStorage.setItem('br.lowmem', n.lowMem ? '1' : '0');
  emit('prefs', n);
  return n;
}

export function getMix(songId) { try { return JSON.parse(localStorage.getItem('br.mix.' + songId) || 'null'); } catch { return null; } }
export function setMix(songId, mix) { localStorage.setItem('br.mix.' + songId, JSON.stringify(mix)); }
export function getNote(songId) { return localStorage.getItem('br.note.' + songId) || ''; }
export function setNote(songId, t) { localStorage.setItem('br.note.' + songId, t); }

/* ---------- IndexedDB: 'kv' (the index) + 'songs' ({id, h, song}) ---------- */
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res) => {
    try {
      const r = indexedDB.open('bandroom', 1);
      r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('kv'); d.createObjectStore('songs', { keyPath: 'id' }).createIndex('h', 'h'); };
      r.onsuccess = () => res(r.result);
      r.onerror = r.onblocked = () => res(null);
    } catch { res(null); }
  });
  return dbp;
}
const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error); });
async function kvGet(k) { const d = await db(); if (!d) return null; return new Promise((res) => { const r = d.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result ?? null); r.onerror = () => res(null); }); }
async function kvSet(k, v) { const d = await db(); if (!d) return; const tx = d.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); return done(tx).catch(() => {}); }
async function recGet(ids) {
  const d = await db(); const out = new Map(); if (!d || !ids.length) return out;
  const st = d.transaction('songs').objectStore('songs');
  await Promise.all(ids.map(id => new Promise((res) => { const r = st.get(id); r.onsuccess = () => { if (r.result) out.set(id, r.result); res(); }; r.onerror = () => res(); })));
  return out;
}
async function recPut(recs) { const d = await db(); if (!d || !recs.length) return; const tx = d.transaction('songs', 'readwrite'); const st = tx.objectStore('songs'); for (const r of recs) st.put(r); return done(tx).catch(() => {}); }
// id -> stored hash, without reading the song bodies (key cursor on the 'h' index)
async function storedHashes() {
  const d = await db(); const out = new Map(); if (!d) return out;
  return new Promise((res) => {
    const r = d.transaction('songs').objectStore('songs').index('h').openKeyCursor();
    r.onsuccess = () => { const c = r.result; if (!c) return res(out); out.set(c.primaryKey, c.key); c.continue(); };
    r.onerror = () => res(out);
  });
}
async function recDelete(ids) { const d = await db(); if (!d || !ids.length) return; const tx = d.transaction('songs', 'readwrite'); for (const id of ids) tx.objectStore('songs').delete(id); return done(tx).catch(() => {}); }

/* ---------- library (in memory) ---------- */
const EMPTY = { songs: [], setlists: [], files: {} };
let library = null;          // index form: songs are light entries
let liteById = new Map();    // id -> light entry (or the whole song when the index carries it inline)
let slById = new Map();
const full = new Map();      // id -> complete song (detail merged with its light entry), loaded on demand
let fileIdx = null;          // path -> hash of files in Cache Storage (mirrors localStorage br.fileIndex)

// a light entry without `h` is a complete song (old single-file library, or a song kept inline by the publisher)
const isLite = (s) => !!(s && s.h && !s.chart && !s.lyrics && !s.markers);
function setLibrary(lib) {
  lib.songs = lib.songs || []; lib.setlists = lib.setlists || []; lib.files = lib.files || {};
  for (const s of lib.songs) { s.sheets ||= []; s.stems ||= []; }
  library = lib;
  liteById = new Map(lib.songs.map(s => [s.id, s]));
  slById = new Map(lib.setlists.map(s => [s.id, s]));
  for (const [id, f] of full) { const l = liteById.get(id); if (!l || (isLite(l) && f.h !== l.h)) full.delete(id); }
  sorted = null;
}
export function getLibrary() { return library || EMPTY; }
/** the complete song if its details are loaded, else its light entry (title, key, bpm, files… but no chart/lyrics) */
export const songById = (id) => full.get(id) || liteById.get(id);
export const setlistById = (id) => slById.get(id);
export const hasDetail = (id) => { const l = liteById.get(id); return !l || !isLite(l) || full.get(id)?.h === l.h; };
export const missingDetails = (ids) => ids.filter(id => id && !hasDetail(id));
export function getFileIndex() { if (!fileIdx) { try { fileIdx = JSON.parse(localStorage.getItem(LS.index) || '{}'); } catch { fileIdx = {}; } } return fileIdx; }
let idxT = 0;
const saveFileIndex = (now) => { clearTimeout(idxT); const w = () => { try { localStorage.setItem(LS.index, JSON.stringify(getFileIndex())); } catch {} }; if (now) w(); else idxT = setTimeout(w, 1000); };
export const lastSync = () => +localStorage.getItem(LS.lastSync) || 0;

// list helpers: songs sorted by title (once per library), lowercase + no-diacritics search key (once per song)
const collator = new Intl.Collator('vi');
let sorted = null;
export function sortedSongs() { return sorted ||= getLibrary().songs.slice().sort((a, b) => collator.compare(a.title || '', b.title || '')); }
export const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
const qkeys = new WeakMap();
export function searchKey(s) { let k = qkeys.get(s); if (k == null) { k = fold(`${s.title} ${s.artist} ${s.key}`); qkeys.set(s, k); } return k; }

export function isOffline(path) {
  if (!window.caches) return true;
  const f = getLibrary().files[path];
  return !!(f && getFileIndex()[path] === f.hash);
}
export function songOfflineState(song) {
  const sh = song.sheets || [], st = song.stems || [];
  if (!sh.length && !st.length) return { have: 0, total: 0, sheetsOk: true, stemsOk: true };
  const sheetsOk = sh.filter(s => isOffline(s.file)).length, stemsOk = st.filter(s => isOffline(s.file)).length;
  return { have: sheetsOk + stemsOk, total: sh.length + st.length, sheetsOk: sheetsOk === sh.length, stemsOk: stemsOk === st.length };
}

/* ---------- start-up: index from IndexedDB (or the pre-split library in localStorage, moved once) ---------- */
let inited = null;
export function init() {
  return inited ||= (async () => {
    let lib = await kvGet('index');
    if (!lib) {
      let old = null; try { old = JSON.parse(localStorage.getItem(LS.lib) || 'null'); } catch {}
      if (old?.songs) {
        if (old.index) lib = old; // saved here only when IndexedDB is unavailable
        else { lib = await adopt(old); if (await db()) { await kvSet('index', lib); localStorage.removeItem(LS.lib); } } // the pre-split app's copy: moved out of localStorage once
      }
    }
    if (lib) setLibrary(lib);
  })().catch((e) => { console.error(e); });
}

const hashStr = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + s.length.toString(36); };
function liteOf(s, h) {
  const e = songEstimate(s); const r2 = (x) => Math.round((+x || 0) * 100) / 100;
  const o = { id: s.id, title: s.title, artist: s.artist, key: s.key, bpm: s.bpm, timeSig: s.timeSig, duration: s.duration || 0, h, est: [r2(e.sec), e.src || '', r2(e.chart)] };
  for (const k of ['offset', 'preroll', 'countIn', 'durationManual']) if (+s[k]) o[k] = s[k];
  if (s.sheets?.length) o.sheets = s.sheets; if (s.stems?.length) o.stems = s.stems; if (s.tracks) o.tracks = s.tracks;
  if (s.chart?.sections?.length) o.hasChart = 1; if (s.lyrics) o.hasLyrics = 1;
  return o;
}
const merge = (detail, lite) => ({ ...detail, h: lite.h, est: lite.est });
// a whole library (old format): keep every song's details in IndexedDB, the light index in memory
async function adopt(remote) {
  const stored = await storedHashes(); const recs = [];
  const songs = (remote.songs || []).map(s => {
    if (!s?.id) return s;
    const h = hashStr(JSON.stringify(s)); const lite = liteOf(s, h);
    if (stored.get(s.id) !== h) recs.push({ id: s.id, h, song: s });
    full.set(s.id, merge(s, lite));
    return lite;
  });
  await recPut(recs);
  return { ...remote, songs };
}

/* ---------- song details on demand ---------- */
const detailUrl = (id, h) => BASE + (getLibrary().detail || 'songs/{id}/song.json').replace('{id}', encodeURIComponent(id)) + '?v=' + h;
const inflight = new Map();
async function fetchDetail(lite) {
  if (!getLibrary().index) throw new Error('no detail files'); // old single-file publish: details came with the library
  const r = await fetch(detailUrl(lite.id, lite.h)); // URL carries the content hash: any cached copy is the right one
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
/** make sure these songs are complete in memory: IndexedDB first, then the network. Resolves when done (never rejects). */
export async function ensureSongs(ids, { recent = false } = {}) {
  await init();
  if (recent) markRecent(ids[0]);
  const need = [...new Set(missingDetails(ids))];
  if (!need.length) return;
  const mine = need.filter(id => !inflight.has(id));
  if (mine.length) {
    const job = (async () => {
      const recs = await recGet(mine); const net = [];
      for (const id of mine) {
        const l = liteById.get(id); const r = recs.get(id);
        if (r && r.h === l.h) full.set(id, merge(r.song, l)); else net.push(id);
      }
      const put = [];
      await pool(net, 6, async (id) => {
        const l = liteById.get(id); const r = recs.get(id);
        try { if (!navigator.onLine) throw new Error('offline'); const song = await fetchDetail(l); put.push({ id, h: l.h, song }); full.set(id, merge(song, l)); }
        catch { if (r) full.set(id, { ...r.song, est: l.est }); } // offline: the older version beats nothing (stays "not loaded" so it is retried)
      });
      await recPut(put);
    })();
    for (const id of mine) inflight.set(id, job);
    job.finally(() => { for (const id of mine) if (inflight.get(id) === job) inflight.delete(id); });
  }
  await Promise.all(need.map(id => inflight.get(id)).filter(Boolean));
}
export async function ensureSong(id, opts) { await ensureSongs([id], opts); return songById(id); }
async function pool(items, n, fn) { const q = items.slice(); await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { while (q.length) await fn(q.shift()); })); }

const recentIds = () => { try { return JSON.parse(localStorage.getItem(LS.recent) || '[]'); } catch { return []; } };
export function markRecent(id) { if (!id) return; const r = recentIds().filter(x => x !== id); r.unshift(id); try { localStorage.setItem(LS.recent, JSON.stringify(r.slice(0, 60))); } catch {} }

// which songs to have offline first: upcoming setlists (nearest first) + recently opened songs (during the sync),
// then the past setlists (first in the background download)
function priorityIds(eager) {
  const lib = getLibrary(); const today = new Date().toISOString().slice(0, 10);
  const up = lib.setlists.filter(sl => (sl.date || '') >= today).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const past = lib.setlists.filter(sl => (sl.date || '') < today).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const of = (sls) => sls.flatMap(sl => (sl.items || []).map(it => it.songId).filter(Boolean));
  const ids = eager ? [...of(up), ...recentIds().slice(0, 30)] : [...of(up), ...recentIds(), ...of(past)];
  return [...new Set(ids)].filter(id => liteById.has(id));
}
// details not in IndexedDB yet (or older than the index)
async function staleIds(ids) { const st = await storedHashes(); return ids.filter(id => { const l = liteById.get(id); return isLite(l) && st.get(id) !== l.h; }); }
async function download(ids, conc, isCancelled) {
  let batch = [];
  const flush = async () => { const b = batch; batch = []; await recPut(b); };
  await pool(ids, conc, async (id) => {
    if (isCancelled()) return;
    const l = liteById.get(id); if (!isLite(l)) return;
    try { const song = await fetchDetail(l); if (liteById.get(id) !== l) return; batch.push({ id, h: l.h, song }); if (full.has(id) && full.get(id).h !== l.h) full.set(id, merge(song, l)); } catch {}
    if (batch.length >= 25) await flush();
  });
  await flush();
}
// the rest of the library in the background, a few at a time, so the whole library ends up offline without slowing the app
let bgRun = 0;
async function background() {
  const run = ++bgRun; const cancelled = () => run !== bgRun || !navigator.onLine;
  await new Promise(r => setTimeout(r, 1500));
  if (cancelled() || navigator.connection?.saveData) return;
  const lib = getLibrary(); const ids = [...new Set([...priorityIds(false), ...lib.songs.map(s => s.id)])];
  const todo = await staleIds(ids); if (cancelled()) return;
  for (let i = 0; i < todo.length && !cancelled(); i += 60) {
    await download(todo.slice(i, i + 60), 3, cancelled);
    emit('details', { done: Math.min(i + 60, todo.length), total: todo.length });
    await new Promise(r => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 800 }) : setTimeout(r, 50)));
  }
  // songs no longer in the library
  if (!cancelled()) { const st = await storedHashes(); await recDelete([...st.keys()].filter(id => !liteById.has(id))); }
}
export async function detailStats() {
  const st = await storedHashes(); let ok = 0, total = 0;
  for (const s of getLibrary().songs) { if (!isLite(s)) continue; total++; if (st.get(s.id) === s.h) ok++; }
  return { ok, total };
}

/* ---------- file access ---------- */
const urlFor = (path, hash) => BASE + path.split('/').map(encodeURIComponent).join('/') + (hash ? '?v=' + hash : '');
const keyFor = (path) => new Request(new URL(urlFor(path), location.href).href);

export async function getFileResponse(path) {
  try {
    const c = await caches.open(CACHE);
    const r = await c.match(keyFor(path));
    if (r) return r;
  } catch {}
  if (!navigator.onLine) return null;
  const h = getLibrary().files[path]?.hash;
  const r = await fetch(urlFor(path, h));
  return r.ok ? r : null;
}
export async function getBlob(path) { const r = await getFileResponse(path); return r ? r.blob() : null; }
export async function getArrayBuffer(path) { const r = await getFileResponse(path); return r ? r.arrayBuffer() : null; }

/* ---------- sync ---------- */
let syncing = null, busy = false;
export const isSyncing = () => busy;

export function sync(opts = {}) {
  if (syncing) return syncing;
  busy = true;
  syncing = doSync(opts).finally(() => { syncing = null; busy = false; });
  return syncing;
}

async function fetchJson(name) {
  const r = await fetch(BASE + name + '?t=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  return r.json();
}
async function doSync({ silent } = {}) {
  emit('sync', { phase: 'start' });
  await init();
  let remote;
  try {
    try { remote = await fetchJson('index.json'); }
    catch (e) { if (e.status !== 404) throw e; remote = await fetchJson('library.json'); } // publisher not updated yet
  } catch (e) {
    busy = false;
    emit('sync', { phase: 'error', error: navigator.onLine ? 'Không tải được thư viện (' + e.message + ')' : 'Đang offline' });
    return false;
  }
  remote.files = remote.files || {};
  const changed = !library || getLibrary().version !== remote.version;
  if (changed) {
    if (!remote.index) remote = await adopt(remote);
    setLibrary(remote);
    await kvSet('index', remote);
    if (!(await db())) try { localStorage.setItem(LS.lib, JSON.stringify(remote)); } catch {} // no IndexedDB: best effort
    emit('library', remote);
    emit('sync', { phase: 'index', changed });
  }
  // chords & lyrics of the songs in coming shows (and recently opened) first: needed offline at the show
  await download(await staleIds(priorityIds(true)), 4, () => false);

  const prefs = getPrefs();
  const stemFiles = new Set(remote.songs.flatMap(s => (s.stems || []).map(x => x.file)));
  const idx = getFileIndex();
  if (!window.caches) { // not a secure context (e.g. Live Sync over LAN http): files stream from the Leader's server
    localStorage.setItem(LS.lastSync, String(Date.now()));
    busy = false;
    emit('sync', { phase: 'done', failed: 0, downloaded: 0, changed });
    emit('library', remote);
    background();
    return true;
  }
  const cache = await caches.open(CACHE);

  // remove files no longer in library (or stems if user disabled them)
  for (const p of Object.keys(idx)) {
    if (!remote.files[p] || (!prefs.downloadStems && stemFiles.has(p))) {
      await cache.delete(keyFor(p)); delete idx[p];
    }
  }
  const todo = Object.entries(remote.files)
    .filter(([p, f]) => idx[p] !== f.hash && (prefs.downloadStems || !stemFiles.has(p)))
    // sheets first so they are usable quickly
    .sort((a, b) => (stemFiles.has(a[0]) ? 1 : 0) - (stemFiles.has(b[0]) ? 1 : 0));
  const total = todo.reduce((n, [, f]) => n + (f.size || 0), 0);
  let doneBytes = 0, doneFiles = 0, failed = 0;
  if (todo.length) emit('sync', { phase: 'files', total, done: 0, files: todo.length, doneFiles: 0 });

  const queue = todo.slice();
  async function worker() {
    while (queue.length) {
      const [p, f] = queue.shift();
      try {
        const r = await fetch(urlFor(p, f.hash), { cache: 'no-store' });
        if (!r.ok) throw new Error(r.status);
        const blob = await r.blob();
        await cache.put(keyFor(p), new Response(blob, { headers: { 'Content-Type': r.headers.get('Content-Type') || blob.type || 'application/octet-stream' } }));
        idx[p] = f.hash;
        saveFileIndex();
      } catch (e) { failed++; }
      doneBytes += f.size || 0; doneFiles++;
      emit('sync', { phase: 'files', total, done: doneBytes, files: todo.length, doneFiles });
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  saveFileIndex(true);
  localStorage.setItem(LS.lastSync, String(Date.now()));
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {}
  busy = false;
  emit('sync', { phase: 'done', failed, downloaded: todo.length - failed, changed });
  emit('library', remote);
  background();
  return true;
}

export async function clearOffline() {
  if (window.caches) await caches.delete(CACHE);
  fileIdx = {}; localStorage.removeItem(LS.index);
  emit('library', getLibrary());
}

export async function storageInfo() {
  try { const e = await navigator.storage.estimate(); return e; } catch { return null; }
}
