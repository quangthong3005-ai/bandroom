// Shared song inbox (Supabase): members with the invite code create / edit songs (info + chord chart) from their phones.
// Drafts are kept on the phone first (usable offline right away) and pushed when online; the Admin imports them into the library.
import * as S from './sync.js';

const K = { code: 'br.cloud.code', name: 'br.cloud.name', drafts: 'br.drafts', queue: 'br.cloud.queue', list: 'br.cloud.list' };
export const EDIT_FIELDS = ['id', 'title', 'artist', 'key', 'bpm', 'bpmUnit', 'timeSig', 'notes', 'lyrics', 'chart', 'countIn', 'durationManual', 'createdBy', 'updatedAt'];
const MERGE_FIELDS = EDIT_FIELDS.filter(f => !['id', 'updatedAt'].includes(f));
export const FIELD_LABEL = { title: 'tên bài', artist: 'ca sĩ', key: 'key', bpm: 'BPM', timeSig: 'nhịp', notes: 'ghi chú', chart: 'hợp âm', countIn: 'đếm vào', createdBy: 'người tạo' };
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
  if (!r.ok) { let j = {}; try { j = await r.json(); } catch {} const e = new Error(j.message || 'Lỗi kết nối kho bài (' + r.status + ')'); e.code = j.code; throw e; }
  return r.status === 204 ? null : r.json();
}

export const pick = (song) => Object.fromEntries(EDIT_FIELDS.filter(f => song[f] !== undefined).map(f => [f, song[f]]));
export const drafts = () => jget(K.drafts, {});
export const queued = () => jget(K.queue, []);
export const cachedShared = () => jget(K.list, []);

const isImported = (r) => !!r.imported_at && Date.parse(r.imported_at) >= Date.parse(r.updated_at) - 1000;
export const sharedRow = (id) => cachedShared().find(r => r.id === id) || null;
// everything this phone knows about songs being written: the band's shared list + local drafts (local wins while unsent)
export function workingSongs({ all = false } = {}) {
  const out = new Map();
  for (const r of cachedShared()) out.set(r.id, { id: r.id, song: r.song, author: r.author, editors: r.editors || [], updatedAt: r.updated_at, imported: isImported(r), state: 'sent' });
  const q = new Set(queued());
  for (const [id, d] of Object.entries(drafts())) {
    if (!q.has(id)) continue;
    const cur = out.get(id);
    out.set(id, { id, song: d.song, author: myName(), editors: cur?.editors || [myName()], updatedAt: d.song.updatedAt, imported: false, state: 'queued' });
  }
  return [...out.values()].filter(x => all || !x.imported).sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
}
export function findWorking(id) { return workingSongs({ all: true }).find(x => x.id === id)?.song || null; }

export async function refreshShared() {
  if (!canEdit() || !navigator.onLine) return cachedShared();
  const rows = await rpc('br_list', { code: myCode() });
  jset(K.list, rows || []);
  return rows || [];
}
export async function checkCode(code, cfg) { await rpc('br_list', { code: code.trim() }, cfg); return true; }

// base = the shared version this edit started from ({song, at}); kept across local re-saves until it is sent
export function saveDraft(song, base) {
  const s = pick({ ...song, updatedAt: new Date().toISOString() });
  const d = drafts(); const prev = d[s.id];
  d[s.id] = { song: s, base: prev && queued().includes(s.id) ? prev.base : (base || null) }; jset(K.drafts, d);
  const q = queued(); if (!q.includes(s.id)) q.push(s.id); jset(K.queue, q);
  return s;
}
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// 3-way merge per field: what I changed wins, everything else takes the newer shared version
export function merge3(mine, base, theirs) {
  const out = { ...theirs, id: mine.id }, clash = [];
  for (const f of MERGE_FIELDS) {
    const m = mine[f], b = base?.[f], t = theirs[f];
    if (!same(m, b)) { out[f] = m; if (!same(t, b) && !same(t, m)) clash.push(f); }
    else if (t !== undefined) out[f] = t;
  }
  return { song: out, clash };
}
function stored(row) {
  const list = cachedShared().filter(r => r.id !== row.id); list.unshift(row); jset(K.list, list);
}
let syncing = null;
async function pushNow() {
  let sent = 0;
  if (!canEdit() || !navigator.onLine) return sent;
  for (const id of queued()) {
    let d = drafts()[id]; if (!d) { jset(K.queue, queued().filter(x => x !== id)); continue; }
    let row;
    for (let attempt = 0; ; attempt++) {
      try { row = await rpc('br_save', { code: myCode(), sid: id, song: d.song, author: myName(), base: d.base?.at || null }); break; }
      catch (e) {
        if (e.message !== 'conflict' || attempt > 2) throw e;
        // someone sent this song after I opened it → merge my changes onto theirs and resend
        const latest = (await rpc('br_list', { code: myCode() }) || []); jset(K.list, latest);
        const r = latest.find(x => x.id === id); if (!r) { d = { ...d, base: null }; continue; }
        const m = merge3(d.song, d.base?.song, r.song);
        d = { song: { ...m.song, updatedAt: new Date().toISOString() }, base: { song: r.song, at: r.updated_at } };
        const all = drafts(); all[id] = d; jset(K.drafts, all);
        window.dispatchEvent(new CustomEvent('br-cloud-merged', { detail: { id, by: r.author, clash: m.clash, song: d.song } }));
      }
    }
    stored(row);
    const all = drafts(); delete all[id]; jset(K.drafts, all);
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
