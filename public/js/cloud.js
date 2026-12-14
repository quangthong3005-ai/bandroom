// Shared song inbox (Supabase): members with the invite code create / edit songs (info + chord chart) from their phones.
// Drafts are kept on the phone first (usable offline right away) and pushed when online; the Admin imports them into the library.
import * as S from './sync.js';

const K = { code: 'br.cloud.code', name: 'br.cloud.name', drafts: 'br.drafts', queue: 'br.cloud.queue', list: 'br.cloud.list' };
export const EDIT_FIELDS = ['id', 'title', 'artist', 'key', 'bpm', 'timeSig', 'notes', 'chart', 'countIn', 'durationManual', 'updatedAt'];
const jget = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const jset = (k, v) => localStorage.setItem(k, JSON.stringify(v));

export function cloudCfg() { const c = S.getLibrary().cloud; return c?.url && c?.anon ? c : null; }
export const myCode = () => localStorage.getItem(K.code) || '';
export const myName = () => localStorage.getItem(K.name) || localStorage.getItem('br.live.name') || '';
export const canEdit = () => !!(cloudCfg() && myCode());
export function setIdentity(code, name) { localStorage.setItem(K.code, code.trim()); if (name != null) localStorage.setItem(K.name, name.trim()); }

async function rpc(fn, body, cfg = cloudCfg()) {
  if (!cfg) throw new Error('Admin chưa bật kho bài online');
  const r = await fetch(`${cfg.url.replace(/\/+$/, '')}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { apikey: cfg.anon, Authorization: 'Bearer ' + cfg.anon, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!r.ok) { let m = ''; try { m = (await r.json()).message; } catch {} throw new Error(m || 'Lỗi kết nối kho bài (' + r.status + ')'); }
  return r.status === 204 ? null : r.json();
}

export const pick = (song) => Object.fromEntries(EDIT_FIELDS.filter(f => song[f] !== undefined).map(f => [f, song[f]]));
export const drafts = () => jget(K.drafts, {});
export const queued = () => jget(K.queue, []);
export const cachedShared = () => jget(K.list, []);

// everything this phone knows about songs being written: shared list + local drafts (local wins while unsent)
export function workingSongs() {
  const out = new Map();
  for (const r of cachedShared()) out.set(r.id, { id: r.id, song: r.song, author: r.author, updatedAt: r.updated_at, imported: !!r.imported_at && Date.parse(r.imported_at) >= Date.parse(r.updated_at) - 1000, state: 'sent' });
  const q = new Set(queued());
  for (const [id, d] of Object.entries(drafts())) {
    const cur = out.get(id);
    if (!cur || Date.parse(d.song.updatedAt || 0) > Date.parse(cur.updatedAt || 0) || q.has(id)) out.set(id, { id, song: d.song, author: myName(), updatedAt: d.song.updatedAt, imported: false, state: q.has(id) ? 'queued' : 'sent' });
  }
  return [...out.values()].sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
}
export function findWorking(id) { return workingSongs().find(x => x.id === id)?.song || null; }

export async function refreshShared() {
  if (!canEdit() || !navigator.onLine) return cachedShared();
  const rows = await rpc('br_list', { code: myCode() });
  jset(K.list, rows || []);
  return rows || [];
}
export async function checkCode(code, cfg) { await rpc('br_list', { code: code.trim() }, cfg); return true; }

export function saveDraft(song) {
  const s = pick({ ...song, updatedAt: new Date().toISOString() });
  const d = drafts(); d[s.id] = { song: s }; jset(K.drafts, d);
  const q = queued(); if (!q.includes(s.id)) q.push(s.id); jset(K.queue, q);
  return s;
}
let syncing = null;
async function pushNow() {
  let sent = 0;
  if (!canEdit() || !navigator.onLine) return sent;
  for (const id of queued()) {
    const d = drafts()[id]; if (!d) { jset(K.queue, queued().filter(x => x !== id)); continue; }
    await rpc('br_save', { code: myCode(), sid: id, song: d.song, author: myName() });
    jset(K.queue, queued().filter(x => x !== id)); sent++;
  }
  await refreshShared().catch(() => {});
  return sent;
}
export function pushQueued() {
  if (syncing) return syncing;
  const p = pushNow();
  syncing = p;
  p.then(() => { if (syncing === p) syncing = null; }, () => { if (syncing === p) syncing = null; });
  return p;
}
window.addEventListener('online', () => { pushQueued().catch(() => {}); });
