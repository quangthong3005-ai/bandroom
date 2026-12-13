// Library + offline file sync (Cache Storage), prefs
const CFG = window.BANDROOM_CONFIG || {};
const BASE = (CFG.contentBase || 'content/').replace(/\/?$/, '/');
const CACHE = 'bandroom-content-v1';
const LS = {
  lib: 'br.library', index: 'br.fileIndex', lastSync: 'br.lastSync', prefs: 'br.prefs',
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

/* ---------- library ---------- */
let library = null;
export function getLibrary() {
  if (library) return library;
  try { library = JSON.parse(localStorage.getItem(LS.lib) || 'null'); } catch { library = null; }
  return library || { songs: [], setlists: [], files: {} };
}
export const songById = (id) => getLibrary().songs.find(s => s.id === id);
export const setlistById = (id) => getLibrary().setlists.find(s => s.id === id);
export function getFileIndex() { try { return JSON.parse(localStorage.getItem(LS.index) || '{}'); } catch { return {}; } }
export const lastSync = () => +localStorage.getItem(LS.lastSync) || 0;

export function isOffline(path) {
  if (!window.caches) return true;
  const lib = getLibrary(); const idx = getFileIndex();
  return !!(lib.files[path] && idx[path] === lib.files[path].hash);
}
export function songOfflineState(song) {
  const files = [...(song.sheets || []).map(s => s.file), ...(song.stems || []).map(s => s.file)];
  const have = files.filter(isOffline).length;
  return { have, total: files.length, sheetsOk: (song.sheets || []).every(s => isOffline(s.file)), stemsOk: (song.stems || []).every(s => isOffline(s.file)) };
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
let syncing = null;
export const isSyncing = () => !!syncing;

export function sync(opts = {}) {
  if (syncing) return syncing;
  syncing = doSync(opts).finally(() => { syncing = null; });
  return syncing;
}

async function doSync({ silent } = {}) {
  emit('sync', { phase: 'start' });
  let remote;
  try {
    const r = await fetch(BASE + 'library.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    remote = await r.json();
  } catch (e) {
    emit('sync', { phase: 'error', error: navigator.onLine ? 'Không tải được thư viện (' + e.message + ')' : 'Đang offline' });
    return false;
  }
  remote.files = remote.files || {};
  const prev = getLibrary();
  const changed = !library || prev.version !== remote.version;
  library = remote;
  localStorage.setItem(LS.lib, JSON.stringify(remote));
  if (changed) emit('library', remote);

  const prefs = getPrefs();
  const stemFiles = new Set(remote.songs.flatMap(s => (s.stems || []).map(x => x.file)));
  const idx = getFileIndex();
  if (!window.caches) { // not a secure context (e.g. Live Sync over LAN http): files stream from the Leader's server
    localStorage.setItem(LS.lastSync, String(Date.now()));
    emit('sync', { phase: 'done', failed: 0, downloaded: 0, changed });
    emit('library', remote);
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
  emit('sync', { phase: 'files', total, done: 0, files: todo.length, doneFiles: 0 });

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
        localStorage.setItem(LS.index, JSON.stringify(idx));
      } catch (e) { failed++; }
      doneBytes += f.size || 0; doneFiles++;
      emit('sync', { phase: 'files', total, done: doneBytes, files: todo.length, doneFiles });
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  localStorage.setItem(LS.index, JSON.stringify(idx));
  localStorage.setItem(LS.lastSync, String(Date.now()));
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {}
  emit('sync', { phase: 'done', failed, downloaded: todo.length - failed, changed });
  emit('library', remote);
  return true;
}

export async function clearOffline() {
  if (window.caches) await caches.delete(CACHE);
  localStorage.removeItem(LS.index);
  emit('library', getLibrary());
}

export async function storageInfo() {
  try { const e = await navigator.storage.estimate(); return e; } catch { return null; }
}
