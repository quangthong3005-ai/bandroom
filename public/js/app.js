import { StemPlayer, Metronome, GridMetronome, TapTempo, unlockAudio, parseTimeSig, getCtx, preloadStems, routingOn, RATES, parseRate } from './audio.js';
import { renderOutputPanel } from './outputs.js';
import { songMarkers, timing, semitonesBetween, transposeChord, transposeKey, buildTimeline, tempoMarkers, breakSong, barAt, prerollDur, chartToText, textToChart, parseTimeSig as parseTS, songEstimate, songEstimateCached, timelineCached, tempoMarkersCached, fmtDurS, durSrcLabel, isCompound, dottedBpm, tempoLabel } from './theory.js';
import { renderChart } from './chart.js';
import * as L from './live.js';
import * as S from './sync.js';
import * as C from './cloud.js';
import { SheetVoice } from './score.js';
import { speakBreak, CountVoice } from './countgen.js';
import { parseLyrics, lyricBars, hasBarMarks } from './lyrics.js';
import { renderMixer, level as mixLevel } from './mixer.js';
import { startI18n, getLang, setLang, LANGS } from './i18n.js';
startI18n();
// key name moved by n semitones ("A" +2 → "B", "Am" −1 → "G#m")
const transposeKeyName = (k, n) => (k ? transposeKey(k, n || 0) : k);
// lyrics page follows the music: highlights the section being played and keeps it in view
function lyricsController(el, song) {
  let tl = null; try { tl = buildTimeline(song); } catch {}
  const blocks = parseLyrics(song.lyrics); let cur = -1;
  const secOfT = (t) => { if (!tl || !tl.sections?.length) return -1; let k = -1; tl.sections.forEach((S, i) => { if (t >= S.t - 0.05) k = i; }); if (k < 0) return -1;
    const name = (tl.sections[k].name || '').toLowerCase(); let seen = 0; for (let i = 0; i <= k; i++) if ((tl.sections[i].name || '').toLowerCase() === name) seen++;
    let c = 0; return blocks.findIndex(b => (b.name || '').toLowerCase() === name && ++c === seen); };
  return { setTime(t) {
    if (memberLocked()) { if (cur !== -1) { cur = -1; el.querySelectorAll('.lyr-sec.cur').forEach(s => s.classList.remove('cur')); } return; } // in a live show the lyrics page is the member's own: no auto-scroll/highlight from the leader's position
    if (t == null) return; const k = secOfT(t); if (k === cur) return; cur = k; el.querySelectorAll('.lyr-sec').forEach((s, i) => s.classList.toggle('cur', i === k));
    const node = el.querySelector('.lyr-sec.cur'); if (node) { const r = node.getBoundingClientRect(); if (r.top < 120 || r.top > innerHeight * 0.55) window.scrollTo({ top: scrollY + r.top - 140, behavior: 'smooth' }); } } };
}
const applyTheme = () => { let t = localStorage.getItem('br.theme') || 'light'; if (t === 'auto') t = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; document.documentElement.dataset.theme = t; const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = t === 'light' ? '#FFFFFF' : '#0B0D17'; };
matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => { if (localStorage.getItem('br.theme') === 'auto') applyTheme(); });
import { renderSheets, releaseSheetUrls } from './sheet.js';

/* ---------- audio source of a song ----------
   Leader Mac (app opened from the admin server on localhost): Backing + Count original files from /media.
   Everyone else: practice stems from the synced library (if any).                                        */
const canTracks = () => L.isLocalHost() && location.pathname.startsWith('/app/') && !(L.isActive() && L.live.state.role === 'member');
function audioDefs(song) {
  if (canTracks() && song?.tracks?.backing) return ['backing', 'count'].filter(k => song.tracks[k]).map(k => ({ name: k, label: k === 'backing' ? 'Backing' : 'Count', file: `media/${song.id}/${song.tracks[k].file}?v=${song.tracks[k].v || ''}` }));
  return song?.stems || [];
}
const tracksMode = (song) => canTracks() && !!song?.tracks?.backing;
const hasAudio = (song) => audioDefs(song).length > 0;
const getAudioBuf = (f) => f.startsWith('media/') ? fetch('/' + f).then(r => r.ok ? r.arrayBuffer() : null) : S.getArrayBuffer(f);
function preloadSong(song) { if (song && hasAudio(song)) preloadStems(audioDefs(song), getAudioBuf); }

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtT = (s) => { s = Math.max(0, s || 0); const m = Math.floor(s / 60), r = Math.floor(s % 60); return m + ':' + String(r).padStart(2, '0'); };
const fmtLong = (s) => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`; };
const DOW = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const parseDate = (d) => { const [y, m, dd] = String(d || '').split('-').map(Number); return y ? new Date(y, m - 1, dd) : null; };
const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const daysUntil = (d) => { const x = parseDate(d); return x ? Math.round((x - today0()) / 864e5) : null; };
const fmtBytes = (b) => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round((b || 0) / 1e3) + ' KB';

const STEM_COLORS = { drum: '#E5484D', bass: '#7C5CFC', guitar: '#F08C00', gtr: '#F08C00', key: '#0090FF', piano: '#0090FF', synth: '#0090FF', vocal: '#D6409F', vox: '#D6409F', click: '#64748B', count: '#64748B', guide: '#64748B', other: '#12A594', perc: '#D9A400', string: '#05A2C2', brass: '#C27C0E' };
const stemColor = (name) => { const n = (name || '').toLowerCase(); for (const k in STEM_COLORS) if (n.includes(k)) return STEM_COLORS[k]; return '#2ED3A0'; };
const PALETTE = ['#FF5A5F', '#A47CFF', '#FF9F40', '#3DB9FF', '#2ED3A0', '#FF6FB5', '#FFD166'];
const ROLES = [['', 'Chưa chọn'], ['vocal', 'Vocal'], ['guitar', 'Guitar'], ['bass', 'Bass'], ['drums', 'Drums'], ['keys', 'Keys'], ['others', 'Khác']];

const ICON = {
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  sync: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 20v-4h-4"/></svg>',
  play: '<svg viewBox="0 0 24 24" class="fill"><path d="M7 4.5v15l13-7.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" class="fill"><rect x="6" y="4.5" width="4.2" height="15" rx="1"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1"/></svg>',
  start: '<svg viewBox="0 0 24 24" class="fill"><rect x="4" y="5" width="2.6" height="14" rx="1"/><path d="M20 5v14L8.5 12z"/></svg>',
  rew: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 3v5h5"/><text x="12" y="15.5" text-anchor="middle" font-size="7.5" font-weight="700" stroke="none" fill="currentColor">5</text></svg>',
  fwd: '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v5h-5"/><text x="12" y="15.5" text-anchor="middle" font-size="7.5" font-weight="700" stroke="none" fill="currentColor">5</text></svg>',
  loop: '<svg viewBox="0 0 24 24"><path d="M17 2l3 3-3 3"/><path d="M3 11V9a4 4 0 0 1 4-4h13"/><path d="M7 22l-3-3 3-3"/><path d="M21 13v2a4 4 0 0 1-4 4H4"/></svg>',
  stage: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/></svg>',
  music: '<svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  metro: '<svg viewBox="0 0 24 24"><path d="M9 3h6l4 18H5z"/><path d="M12 15l5-9"/><path d="M7 15h10"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  cloud: '<svg viewBox="0 0 24 24"><path d="M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19.5 10 4 4 0 0 1 18 18z"/><path d="M12 11v6M9.5 14.5L12 17l2.5-2.5"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  zin: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3M8 11h6M11 8v6"/></svg>',
  zout: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3M8 11h6"/></svg>',
  moon: '<svg viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  mixer: '<svg viewBox="0 0 24 24"><path d="M6 4v16M12 4v16M18 4v16"/><rect x="3.5" y="13" width="5" height="3" rx="1" fill="currentColor"/><rect x="9.5" y="7" width="5" height="3" rx="1" fill="currentColor"/><rect x="15.5" y="15" width="5" height="3" rx="1" fill="currentColor"/></svg>',
  pencil: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>',
};

/* ---------------- global state ---------------- */
let player = null;      // StemPlayer for current song
let playerSongId = null;
let cleanup = null;     // current view cleanup
let wakeLock = null;
const metro = new Metronome();
let liveMm = null; // performance-mode click (follows the song's tempo map)
const tapper = new TapTempo();

// count-in when practising a song: admin default (song.countIn) unless this device changed it. Live shows use the setlist's count-ins.
const songCountIn = (song) => { const v = localStorage.getItem('br.cin.' + song.id); return v != null ? +v : Math.max(0, +song.countIn || 0); };
const setSongCountIn = (song, n) => { if (n === Math.max(0, +song.countIn || 0)) localStorage.removeItem('br.cin.' + song.id); else localStorage.setItem('br.cin.' + song.id, String(n)); };
function disposePlayer() { if (player) { player.dispose(); player = null; playerSongId = null; } }
// Build a player for a song outside any view (so the next song of a setlist is decoded & scheduled before its page opens)
function makePlayer(song, onProgress) {
  const p = new StemPlayer(); const prefs = S.getPrefs(); const mix = S.getMix(song.id);
  p.setSongInfo(song);
  p.countInBars = songCountIn(song);
  p.clickOn = mix?.clickOn ?? false; p.clickVol = mix?.clickVol ?? prefs.clickVol;
  p.clickRate = parseRate(localStorage.getItem('br.rate.' + song.id) || 1);
  p._loading = p.load(audioDefs(song), getAudioBuf, onProgress).catch(e => console.error(e)).then(() => {
    if (mix?.stems) for (const s of p.stems) { const m = mix.stems[s.name]; if (m) Object.assign(s, { vol: m.vol ?? 1, mute: !!m.mute, solo: !!m.solo }); }
    p.applyGains(); applyLiveToPlayer(p);
  });
  return p;
}
// Screen stays on during a show. Wake Lock API needs https; over the band's Wi-Fi (http://192.168…) phones fall back to NoSleep
// (a tiny silent looping video), which must be switched on inside a tap — so it arms itself and starts on the next touch.
let wantAwake = false, noSleep = null, noSleepLoading = null;
const hasWakeLock = () => 'wakeLock' in navigator && window.isSecureContext;
function loadNoSleep() {
  return noSleepLoading ||= new Promise((res) => { if (window.NoSleep) return res(); const sc = document.createElement('script'); sc.src = 'vendor/nosleep.min.js'; sc.onload = res; sc.onerror = res; document.head.appendChild(sc); })
    .then(() => { if (window.NoSleep && !noSleep) noSleep = new window.NoSleep(); });
}
document.addEventListener('pointerdown', () => { if (wantAwake && noSleep && !noSleep.isEnabled) { try { noSleep.enable(); } catch {} } }, true);
async function keepAwake(on) {
  wantAwake = on;
  try {
    if (hasWakeLock()) {
      if (on && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
      if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } else if (on) loadNoSleep();
    else if (noSleep?.isEnabled) noSleep.disable();
  } catch {}
}

function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms);
}

/* ---------------- router ---------------- */
let lastRouteHash = null;
let routeKeepY = 0; // scroll position a re-render of the same page goes back to
// Songs a page needs complete (chart, lyrics…). The library index only has list fields; details come from the phone's
// store (IndexedDB) or the network, so the page is drawn once they are there.
const slSongIds = (slId) => (S.setlistById(slId)?.items || []).filter(it => it.songId).map(it => it.songId);
function songsFor(name, parts, q) {
  const id = decodeURIComponent(parts[1] || '');
  if (name === 'song') { if (q.sl) S.ensureSongs(slSongIds(q.sl)); return [id]; } // rest of the setlist (next song, chain) in the background
  if (name === 'edit') return id && id !== 'new' ? [id] : [];
  if (name === 'setlist' || name === 'live') return slSongIds(id);
  if (name === 'sync') { const today = new Date().toISOString().slice(0, 10); const sls = S.getLibrary().setlists;
    S.ensureSongs(sls.flatMap(sl => slSongIds(sl.id))); return sls.filter(sl => (sl.date || '') >= today).flatMap(sl => slSongIds(sl.id)); }
  return [];
}
function withSongs(view, ids, draw) {
  if (!S.missingDetails(ids).length) return draw();
  let dead = false, inner = null;
  const spin = setTimeout(() => { if (!dead) view.innerHTML = `<div class="loading"><div class="spinner"></div><span>Đang tải bài…</span></div>`; }, 150); // from the phone's store it is quicker than that
  S.ensureSongs(ids).then(() => {
    clearTimeout(spin);
    if (dead || !view.isConnected) return;
    if (S.missingDetails(ids).length && !navigator.onLine) toast('Có bài chưa tải hợp âm/lời về máy — cần có mạng', 4000);
    view.replaceChildren(); inner = draw(); if (routeKeepY) window.scrollTo(0, routeKeepY);
  });
  return () => { dead = true; if (typeof inner === 'function') inner(); };
}
// how many app pages are behind this one in the tab's history (← uses history.back() only inside the app)
let navDepth = -1, navReplace = false;
function trackDepth() {
  const st = history.state;
  if (st?.brDepth == null) { try { history.replaceState({ ...(st && typeof st === 'object' ? st : {}), brDepth: navReplace ? Math.max(0, navDepth) : navDepth + 1 }, ''); } catch {} }
  navReplace = false; navDepth = history.state?.brDepth ?? 0;
}
function route() {
  trackDepth();
  const hash = location.hash.slice(1) || '/setlists';
  const [pathPart, qs] = hash.split('?');
  const parts = pathPart.split('/').filter(Boolean);
  const q = Object.fromEntries(new URLSearchParams(qs || ''));
  if (cleanup) { try { cleanup(); } catch {} cleanup = null; }
  const same = location.hash === lastRouteHash; lastRouteHash = location.hash; const keepY = same ? window.scrollY : 0; routeKeepY = keepY;
  const old = $('#view'); const view = old.cloneNode(false); old.replaceWith(view); // drop old listeners
  if (!same) view.classList.add('enter');
  const name = parts[0];
  if ((name !== 'song' || decodeURIComponent(parts[1] || '') !== playerSongId) && !(L.isActive() && player?.playing)) disposePlayer(); // a live show keeps playing while the leader looks at other pages
  if (name !== 'metronome' && name !== 'live' && metro.running) metro.stop();
  keepAwake(name === 'live' || L.isActive()); // screen stays on during a show (performance mode or Live Sync)
  document.body.dataset.view = name;
  $$('#tabbar a').forEach(a => a.classList.toggle('active', a.dataset.tab === ({ setlist: 'setlists', song: 'songs', edit: 'songs', live: 'setlists' }[name] || name)));
  releaseSheetUrls();
  if (name === 'song' || name === 'edit') S.markRecent(decodeURIComponent(parts[1] || ''));
  const need = songsFor(name, parts, q);
  switch (name) {
    case 'setlist': cleanup = withSongs(view, need, () => viewSetlist(view, decodeURIComponent(parts[1]))); break;
    case 'songs': cleanup = viewSongs(view, q); break;
    case 'edit': cleanup = withSongs(view, need, () => viewEdit(view, decodeURIComponent(parts[1] || 'new'), q)); break;
    case 'song': cleanup = withSongs(view, need, () => viewSong(view, decodeURIComponent(parts[1]), q)); break;
    case 'live': cleanup = withSongs(view, need, () => viewLive(view, decodeURIComponent(parts[1]), +parts[2] || 0)); break;
    case 'metronome': cleanup = viewMetronome(view, q); break;
    case 'settings': cleanup = viewSettings(view); break;
    case 'sync': cleanup = withSongs(view, need, () => viewSync(view)); break;
    default: cleanup = viewSetlists(view);
  }
  window.scrollTo(0, keepY); if (keepY) requestAnimationFrame(() => window.scrollTo(0, keepY)); // re-render of the same page keeps its scroll position
}

/* ---------------- helpers ---------------- */
const songItems = (sl) => (sl.items || []).filter(it => !it.type || it.type === 'song');
const songLen = (song) => songEstimateCached(song).sec;
const nextSongAfter = (sl, idx) => { const it = sl.items.slice(idx + 1).find(x => !x.type || x.type === 'song'); return it && S.songById(it.songId); };
const breakLen = (sl, idx) => { const it = sl.items[idx]; return +it.bars > 0 ? buildTimeline(breakSong(it, nextSongAfter(sl, idx))).end : 0; };
const setlistDuration = (sl) => (sl.items || []).reduce((n, it, idx) => n + (it.type === 'break' ? breakLen(sl, idx) : songLen(S.songById(it.songId))), 0);
const tempoLine = (song) => { const tm = tempoMarkersCached(song); if (timelineCached(song).noTempo) return ''; return tm.map((x, k) => `${k ? `<em>ô ${x.bar}</em> ` : ''}${x.bpm}<small>${x.timeSig}</small>`).join(' → '); };
function syncButton() { return `<button class="icon-btn sync-btn ${S.isSyncing() ? 'spin' : ''}" data-act="sync" aria-label="Đồng bộ">${ICON.sync}</button>`; }
function bindCommon(view) {
  view.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act="sync"]'); if (b) { runSync(); }
    const bk = e.target.closest('[data-act="back"]'); if (bk) { if (navDepth > 0) history.back(); else { navReplace = true; location.replace('#' + (bk.dataset.to || '#/setlists').replace(/^#/, '')); } } // opened from a link: ← goes up inside the app, never back to the previous website
  });
}
function offlineDot(song) {
  const st = S.songOfflineState(song);
  if (!st.total) return '';
  return st.have === st.total ? `<span class="off ok" title="Đã tải offline">${ICON.check}</span>` : `<span class="off" title="Chưa tải đủ (${st.have}/${st.total})">${ICON.cloud}</span>`;
}

/* ---------------- views: setlists ---------------- */
function viewSetlists(view) {
  const lib = S.getLibrary();
  const sls = (lib.setlists || []).slice();
  const up = sls.filter(s => (daysUntil(s.date) ?? 0) >= 0).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const past = sls.filter(s => (daysUntil(s.date) ?? 0) < 0).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const card = (s) => {
    const d = parseDate(s.date); const du = daysUntil(s.date);
    const badge = du === 0 ? '<span class="badge hot">Hôm nay</span>' : du === 1 ? '<span class="badge hot">Ngày mai</span>' : du > 1 && du <= 14 ? `<span class="badge">Còn ${du} ngày</span>` : '';
    return `<a class="card sl-card ${du != null && du < 0 ? 'past' : ''}" href="#/setlist/${encodeURIComponent(s.id)}">
      <div class="date-block">${d ? `<span class="dow">${DOW[d.getDay()]}</span><b>${d.getDate()}</b><span>TH${d.getMonth() + 1}</span>` : '<b>—</b>'}</div>
      <div class="sl-main"><h3>${esc(s.name)}</h3>
        <p>${esc([s.venue, s.time].filter(Boolean).join(' · ')) || '&nbsp;'}</p>
        <p class="meta">${songItems(s).length} bài · ${fmtLong(setlistDuration(s))} · ${Math.round(setlistDuration(s))} s</p></div>
      ${badge}</a>`;
  };
  view.innerHTML = `
    <header class="bar"><div class="bar-title"><h1>Setlist</h1><small>${esc(lib.band || 'BandRoom')}</small></div>${syncButton()}</header>
    <div class="content">
      ${!sls.length ? emptyLibrary() : ''}
      ${up.length ? `<h2 class="sec">Sắp diễn</h2><div class="cards">${up.map(card).join('')}</div>` : ''}
      ${past.length ? `<h2 class="sec">Đã diễn</h2><div class="cards" id="pastcards">${past.slice(0, 20).map(card).join('')}</div>${past.length > 20 ? `<button class="btn wide" id="pastmore">Xem thêm ${past.length - 20} buổi đã diễn</button>` : ''}` : ''}
    </div>`;
  $('#pastmore', view)?.addEventListener('click', (e) => { $('#pastcards', view).insertAdjacentHTML('beforeend', past.slice(20).map(card).join('')); e.currentTarget.remove(); });
  bindCommon(view);
}
function emptyLibrary() {
  return `<div class="empty big"><div class="empty-ico">${ICON.music}</div><b>Chưa có dữ liệu</b><p>Kết nối mạng rồi bấm đồng bộ để tải setlist, sheet và backing track về máy.</p><button class="btn primary" data-act="sync">${ICON.sync} Đồng bộ ngay</button></div>`;
}

function viewSetlist(view, id) {
  const sl = S.setlistById(id);
  if (!sl) { view.innerHTML = `<header class="bar"><button class="icon-btn" aria-label="Quay lại" data-act="back">${ICON.back}</button><h1>Không tìm thấy</h1></header>`; bindCommon(view); return; }
  const d = parseDate(sl.date);
  let n = 0;
  const rows = (sl.items || []).map((it) => {
    if (it.type === 'break') {
      const nx = nextSongAfter(sl, sl.items.indexOf(it)); const bs = breakSong(it, nx);
      return `<div class="row brk2"><span class="bk-ic">⏸</span><div class="row-main"><b>NGHỈ${+it.bars > 0 ? ` · ${it.bars} ô` : ''}</b><small>${esc(it.label || '')}${+it.bars > 0 ? `${it.label ? ' · ' : ''}${bs.bpm} BPM ${bs.timeSig}${it.click === false ? ' · không click' : ' · có click'} · ${fmtT(breakLen(sl, sl.items.indexOf(it)))}` : ''}</small></div></div>`;
    }
    const song = S.songById(it.songId); const idx = n++;
    if (!song) return `<div class="row missing"><span class="num">${idx + 1}</span><div class="row-main"><b>Bài đã bị xoá</b></div></div>`;
    return `<a class="row" href="#/song/${encodeURIComponent(song.id)}?sl=${encodeURIComponent(sl.id)}&i=${idx}">
      <span class="num">${idx + 1}</span>
      <div class="row-main"><b>${esc(song.title)}</b><small>${esc([song.artist, it.note].filter(Boolean).join(' · '))}</small>${tempoLine(song) ? `<span class="tline">${tempoLine(song)}</span>` : ''}</div>
      <div class="row-tags">${(it.key || song.key) ? `<span class="tag key">${esc(it.key || song.key)}</span>` : ''}${songLen(song) ? `<span class="tag dur" title="${esc(durSrcLabel(songEstimate(song).src))}">${fmtDurS(songLen(song))}</span>` : ''}${offlineDot(song)}</div></a>`;
  }).join('');
  view.innerHTML = `
    <header class="bar"><button class="icon-btn" aria-label="Quay lại" data-act="back" data-to="#/setlists">${ICON.back}</button>
      <div class="bar-title"><h1>${esc(sl.name)}</h1><small>${d ? `${DOW[d.getDay()]}, ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}` : ''}${sl.time ? ' · ' + esc(sl.time) : ''}</small></div>${syncButton()}</header>
    <div class="content">
      <div class="sl-head">
        ${sl.venue ? `<div class="venue">${esc(sl.venue)}</div>` : ''}
        <div class="sl-stats"><span><b>${songItems(sl).length}</b> bài</span><span><b>${fmtLong(setlistDuration(sl))}</b> tổng · ${Math.round(setlistDuration(sl))} s</span></div>
        ${sl.notes ? `<p class="notes">${esc(sl.notes)}</p>` : ''}
        <a class="btn primary wide" href="#/live/${encodeURIComponent(sl.id)}/0">${ICON.stage} Chế độ diễn</a>
        <label class="set-row chainrow"><div><b>Chạy liền setlist</b><small>Hết bài → bài sau tự vào đúng phách (kèm đoạn nghỉ nếu có). Bấm ▶ ở bài đầu.</small></div><input type="checkbox" class="sw" id="chainsw" ${S.getPrefs().chain ? 'checked' : ''}></label>
      </div>
      <div class="rows">${rows || '<div class="empty">Setlist trống</div>'}</div>
    </div>`;
  bindCommon(view);
  $('#chainsw', view)?.addEventListener('change', (e) => S.setPrefs({ chain: e.target.checked }));
}

/* ---------------- views: songs ---------------- */
function viewSongs(view, q) {
  const lib = S.getLibrary();
  view.innerHTML = `
    <header class="bar"><div class="bar-title"><h1>Bài hát</h1><small>${lib.songs.length} bài</small></div>${C.canEdit() ? `<a class="btn small primary newsong" href="#/edit/new">＋ Tạo bài</a>` : ''}${syncButton()}</header>
    <div class="content">
      ${C.canEdit() ? '<div id="working"></div>' : ''}
      <div class="search"><input type="search" placeholder="Tìm bài, ca sĩ, key…" value="${esc(q.q || '')}" autocomplete="off"></div>
      <div class="rows" id="songrows"></div><div id="songmore"></div>
      ${!lib.songs.length ? emptyLibrary() : ''}
    </div>`;
  const rowsEl = $('#songrows', view);
  const rowHtml = (s) => `<a class="row" href="#/song/${encodeURIComponent(s.id)}">
      <span class="num ico" style="--c:${PALETTE[[...s.title].reduce((h, c) => h + c.charCodeAt(0), 0) % PALETTE.length]}">${esc((s.title || '?')[0])}</span>
      <div class="row-main"><b>${esc(s.title)}</b><small>${esc(s.artist || '')}${songLen(s) ? ' · ' + fmtDurS(songLen(s)) : ''}${s.stems?.length ? ` · ${s.stems.length} stems` : ''}</small></div>
      <div class="row-tags">${s.key ? `<span class="tag key">${esc(s.key)}</span>` : ''}${s.bpm ? `<span class="tag">${s.bpm}</span>` : ''}${offlineDot(s)}</div></a>`;
  // thousands of songs: rows are added in chunks as the list scrolls (search results too)
  let list = [], shown = 0;
  const more = (n) => { const part = list.slice(shown, shown + n); shown += part.length; if (part.length) rowsEl.insertAdjacentHTML('beforeend', part.map(rowHtml).join('')); };
  const draw = (term, first) => {
    const t = S.fold(term);
    list = t ? S.sortedSongs().filter(s => S.searchKey(s).includes(t)) : S.sortedSongs();
    shown = 0; rowsEl.innerHTML = '';
    more(first ? Math.max(60, Math.ceil((routeKeepY + innerHeight) / 60) + 20) : 60);
    if (!list.length) rowsEl.innerHTML = lib.songs.length ? '<div class="empty">Không có kết quả</div>' : '';
  };
  draw(q.q, true);
  const io = new IntersectionObserver((en) => { if (en.some(e => e.isIntersecting) && shown < list.length) more(150); }, { rootMargin: '1200px 0px' });
  io.observe($('#songmore', view));
  if (C.canEdit()) {
    const drawW = () => {
      const w = C.workingSongs(); const el = $('#working', view); if (!el) return;
      el.innerHTML = w.length ? `<h3 class="sec-h">Chờ duyệt <small>${w.length} bài · cả band cùng sửa được</small></h3><div class="rows">${w.map(x => { const inLib = !!S.songById(x.id);
        return `<a class="row" href="#/edit/${encodeURIComponent(x.id)}">
        <span class="num ico" style="--c:${inLib ? '#0E9F6E' : '#C2410C'}">${ICON.pencil}</span><div class="row-main"><b>${esc(x.song.title || 'Chưa đặt tên')}</b><small>${inLib ? 'Sửa bài đã có' : 'Bài mới'}${x.song.createdBy && !inLib ? ' của ' + esc(x.song.createdBy) : ''}${x.editors?.length ? ' · sửa: ' + esc(x.editors.join(', ')) : ''} · ${fmtWhen(x.updatedAt)}</small></div>
        <div class="row-tags">${x.song.bpm ? `<span class="tag">${x.song.bpm}</span>` : ''}<span class="tag ${x.state === 'queued' ? 'warn' : ''}">${x.state === 'queued' ? 'Chưa gửi' : 'Chờ duyệt'}</span></div></a>`; }).join('')}</div>` : '';
    };
    drawW(); C.pushQueued().then(drawW).catch(() => {}); C.refreshShared().then(drawW).catch(() => {});
  }
  let typing = 0;
  $('.search input', view).addEventListener('input', (e) => { clearTimeout(typing); const v = e.target.value; typing = setTimeout(() => { draw(v); history.replaceState(history.state, '', '#/songs?q=' + encodeURIComponent(v)); }, 120); });
  bindCommon(view);
  return () => { io.disconnect(); clearTimeout(typing); };
}

/* ---------------- view: write / edit a song on the phone (members with the invite code) ---------------- */
const slugId = (t) => (String(t || 'bai').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'bai') + '-' + Math.random().toString(36).slice(2, 6);
const EPOCH = '1970-01-01T00:00:00Z';
const fmtWhen = (t) => t ? new Date(t).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '';
function viewEdit(view, id, q) {
  if (!C.canEdit()) { view.innerHTML = `<header class="bar"><button class="icon-btn" aria-label="Quay lại" data-act="back" data-to="#/songs">${ICON.back}</button><h1>Soạn bài</h1></header><div class="content"><div class="empty">Cần mã mời của Admin — nhập trong <a href="#/settings">Cài đặt</a>.</div></div>`; bindCommon(view); return; }
  const isNew = id === 'new';
  // what this edit starts from: my unsent draft › the band's pending version › the approved library song
  const row = isNew ? null : C.sharedRow(id);
  const draft = isNew ? null : (C.queued().includes(id) ? C.drafts()[id] : null);
  const libSong = isNew ? null : S.songById(id);
  const pendingRow = row && !(row.imported_at && Date.parse(row.imported_at) >= Date.parse(row.updated_at) - 1000) ? row : null;
  const startFrom = draft?.song || pendingRow?.song || (libSong && C.pick(libSong)) || row?.song || null;
  const base = draft?.base || (pendingRow ? { song: pendingRow.song, at: pendingRow.updated_at } : { song: libSong ? C.pick(libSong) : (row?.song || null), at: row?.updated_at || EPOCH });
  const song = startFrom ? JSON.parse(JSON.stringify(startFrom)) : { id: '', title: '', artist: '', key: '', bpm: 0, timeSig: '4/4', notes: '', countIn: 0, createdBy: C.myName(), chart: { pickup: 0, pickupChords: [], sections: [] } };
  if (!isNew && !startFrom) { view.innerHTML = `<header class="bar"><button class="icon-btn" aria-label="Quay lại" data-act="back" data-to="#/songs">${ICON.back}</button><h1>Soạn bài</h1></header><div class="content"><div class="empty">Không tìm thấy bài này — thử Đồng bộ.</div></div>`; bindCommon(view); return; }
  const status = draft ? ['warn', 'Chưa gửi'] : pendingRow ? ['', 'Chờ duyệt'] : libSong ? ['ok', 'Đã duyệt'] : ['', 'Bài mới'];
  const who = row ? `${row.song?.createdBy ? 'Tạo: ' + esc(row.song.createdBy) + ' · ' : ''}${(row.editors || []).length ? 'Đã sửa: ' + esc(row.editors.join(', ')) + ' · ' : ''}${fmtWhen(row.updated_at)}` : (libSong ? 'Sửa bài đã duyệt — gửi Admin duyệt lại' : 'Bài mới — cả band thấy trong “Chờ duyệt” sau khi gửi');
  const TS = ['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '12/8'];
  const SPEEDS = [50, 75, 90, 100];
  view.innerHTML = `
    <header class="bar"><button class="icon-btn" aria-label="Quay lại" data-act="back" data-to="#/songs">${ICON.back}</button>
      <div class="bar-title"><h1>${isNew ? 'Bài mới' : 'Sửa bài'} <span class="tag ${status[0]}">${status[1]}</span></h1><small>${who}</small></div>
      <button class="btn small primary" id="ed-save">Lưu & gửi</button></header>
    <div class="content edit">
      <div class="ed-fresh" id="ed-fresh" hidden></div>
      <div class="card ed-grid">
        <label class="span2"><small>Tên bài</small><input id="ed-title" value="${esc(song.title)}" placeholder="VD: Hotel California"></label>
        <label class="span2"><small>Ca sĩ / nghệ sĩ</small><input id="ed-artist" value="${esc(song.artist)}"></label>
        <label><small>Key</small><input id="ed-key" value="${esc(song.key)}" placeholder="Am" autocapitalize="off"></label>
        <label><small>BPM</small><input id="ed-bpm" type="number" inputmode="decimal" step="0.5" min="20" max="320" value="${song.bpm || ''}" placeholder="120"></label>
        <label><small>Nhịp</small><select id="ed-ts">${TS.map(t => `<option ${song.timeSig === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <label><small>Đếm vào khi tập (ô)</small><input id="ed-ci" type="number" inputmode="numeric" min="0" max="16" value="${song.countIn || 0}"></label>
        <label class="span2"><small>Ghi chú hiện trên sheet</small><input id="ed-notes" value="${esc(song.notes)}" placeholder="VD: Capo 2"></label>
      </div>
      <div class="card ed-chart">
        <div class="ed-ch-head"><b>Hợp âm</b><div class="seg small ed-mode"><button data-edm="grid">Theo ô nhịp</button><button data-edm="text">Gõ nhanh</button></div></div>
        <div id="ed-grid"></div>
        <div id="ed-textwrap" hidden>
          <div class="ed-chips">${['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Bridge', 'Solo', 'Outro'].map(n => `<button data-ins="[${n}]">${n}</button>`).join('')}<button data-ins="%">% lặp ô</button><button data-ins="L:2">L:2 lặng</button><button data-ins=":2">:2 phách</button></div>
          <textarea id="ed-text" rows="9" spellcheck="false" autocapitalize="off" autocorrect="off" placeholder="[Intro]\nC G Am F\n[Verse]\nC G Am:2 F:2"></textarea>
          <p class="muted ed-help">Mỗi đoạn mở bằng <b>[Tên]</b>. Mỗi hợp âm = 1 ô. <b>Am:2</b> = 2 phách, <b>%</b> = lặp ô trước, <b>L:2</b> = lặng 2 phách, <b>[Solo 8 ô]</b> = đoạn không hợp âm, <b>[Chorus 6/8 150bpm]</b> = đổi nhịp/tempo.</p>
        </div>
      </div>
      <div class="card"><b>Lời bài hát</b> <small class="muted">tuỳ chọn</small>
        <textarea id="ed-lyrics" rows="6" spellcheck="false" placeholder="[Verse 1]\nHolding me back | gravity's holding me back\nI want you to | hold out the palm of your hand">${esc(song.lyrics || '')}</textarea>
        <p class="muted ed-help"><b>[Tên đoạn]</b> như hợp âm. Dấu <b>|</b> hoặc xuống dòng = xuống dòng mới.</p>
      </div>
      <div class="card"><div class="ed-prevh"><b>Xem trước</b><small class="muted">Chạm một ô để chạy từ ô đó</small></div><div id="ed-prev"></div></div>
      <div class="edmm" id="edmm">
        <div class="edmm-main">
          <button class="edmm-go" data-m="go" aria-label="Chạy metronome">${ICON.play}</button>
          <div class="edmm-pos"><b id="edm-bar">Ô 1</b><small id="edm-sec"></small></div>
          <div class="edmm-dots" id="edm-dots"></div>
          <div class="edmm-bpm"><b id="edm-bpm">–</b><small id="edm-bpml">BPM</small></div>
          <button class="edmm-more" data-m="more" aria-label="Tuỳ chỉnh">⋯</button>
        </div>
        <div class="edmm-ext">
          <div class="edmm-row"><span>Tempo bài</span><div class="edmm-ctl"><button data-m="-" aria-label="Giảm tempo">−</button><button data-m="+" aria-label="Tăng tempo">+</button><button class="tap" data-m="tap">Tap</button><button class="tap" data-m="half">½ / ×2</button></div></div>
          <div class="edmm-row"><span>Tốc độ tập</span><div class="seg small">${SPEEDS.map(v => `<button data-speed="${v}" class="${v === 100 ? 'active' : ''}">${v}%</button>`).join('')}</div></div>
          <div class="edmm-row"><span>Click</span><div class="seg small">${RATES.map(([r, l]) => `<button data-rate="${r}" class="${r === 1 ? 'active' : ''}">${l}</button>`).join('')}</div></div>
          <div class="edmm-row"><span>Chạy từ</span><div class="edmm-ctl"><button class="tap" data-m="from0">Đầu bài</button><b id="edm-from">đầu bài</b><button class="tap" data-m="loop">Lặp đoạn: <b id="edm-loop">tắt</b></button></div></div>
          <div class="edmm-row"><span>Đếm vào</span><div class="edmm-ctl"><button data-m="ci-" aria-label="Bớt ô đếm vào">−</button><b id="edm-ci">0 ô</b><button data-m="ci+" aria-label="Thêm ô đếm vào">+</button></div></div>
          <div class="edmm-row"><span>Âm lượng</span><input type="range" min="0" max="1.5" step="0.01" id="edm-vol" value="0.9"><button class="tap" data-m="acc">Nhấn phách 1: <b id="edm-acc">bật</b></button></div>
        </div>
      </div>
    </div>`;
  bindCommon(view);
  if (q?.focus === 'lyrics') setTimeout(() => { const t = $('#ed-lyrics', view); if (t) { t.scrollIntoView({ block: 'center' }); t.focus(); } }, 50);
  const get = () => {
    const ts = $('#ed-ts', view).value;
    return { ...song, title: $('#ed-title', view).value.trim(), artist: $('#ed-artist', view).value.trim(), key: $('#ed-key', view).value.trim(), bpm: Math.round((+$('#ed-bpm', view).value || 0) * 2) / 2,
      timeSig: ts, countIn: Math.max(0, Math.min(16, Math.round(+$('#ed-ci', view).value || 0))), notes: $('#ed-notes', view).value.trim(), lyrics: $('#ed-lyrics', view).value.replace(/\s+$/, ''),
      chart: G.mode === 'text' ? textToChart($('#ed-text', view).value, parseTS(ts).beats) : JSON.parse(JSON.stringify(G.chart)) };
  };
  /* ---- chord chart editor, same model as Admin: sections (marker, meter, tempo) → chords with beats ---- */
  const G = { mode: localStorage.getItem('br.edmode') || 'grid', chart: JSON.parse(JSON.stringify(song.chart?.sections ? song.chart : { pickup: 0, pickupChords: [], sections: [] })) };
  G.chart.pickupChords ||= []; G.chart.sections.forEach(x => { x.chords ||= []; }); // sections may hold only a bar count
  G.chart.pickupChords ||= []; G.chart.sections ||= [];
  const MARKS = ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Post-Chorus', 'Bridge', 'Interlude', 'Solo', 'Guitar solo', 'Keyboard solo', 'Break', 'Outro', 'Ending'];
  const TSO = ['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '9/8', '12/8'];
  const bpbOf = (sec) => parseTS(sec?.timeSig || $('#ed-ts', view).value).beats;
  function gridHTML() {
    const ts0 = $('#ed-ts', view)?.value || song.timeSig || '4/4'; const b0 = parseTS(ts0).beats;
    let bar = 1;
    const secs = G.chart.sections.map((sec, si) => {
      const bpb = bpbOf(sec); const beats = sec.chords.reduce((a, c) => a + (+c.beats || 0), 0);
      const nb = sec.chords.length ? Math.ceil(beats / bpb - 1e-6) : (+sec.bars || 0); const from = bar; bar += nb;
      return `<div class="gsec" data-si="${si}">
        <div class="gsec-h"><input class="gname" list="ed-marks" data-g="name" value="${esc(sec.name)}" placeholder="Tên đoạn"><span class="gbars">${nb ? `ô ${from}–${from + nb - 1} · ${nb} ô` : 'trống'}</span>
          <span class="gacts"><button data-ga="up" aria-label="Lên">↑</button><button data-ga="down" aria-label="Xuống">↓</button><button data-ga="dup" aria-label="Nhân đôi">⧉</button><button data-ga="del" aria-label="Xoá đoạn">✕</button></span></div>
        <div class="gsec-m"><label>Nhịp<select data-g="timeSig"><option value="">theo bài (${ts0})</option>${TSO.map(t => `<option ${sec.timeSig === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
          <label>BPM<input data-g="bpm" type="number" inputmode="decimal" min="20" max="320" value="${sec.bpm || ''}" placeholder="theo bài"></label>
          ${sec.chords.length ? '' : `<label>Số ô<input data-g="bars" type="number" inputmode="numeric" min="0" max="64" value="${sec.bars || ''}" placeholder="0"></label>`}</div>
        <div class="gch">${sec.chords.map((c, ci) => `<div class="gcell" data-ci="${ci}"><input data-gc="c" value="${esc(c.c)}" placeholder="C" title="Hợp âm — gõ L để ghi dấu lặng" autocapitalize="characters" autocomplete="off" spellcheck="false"><div class="gbeat"><button data-gb="-1" aria-label="Bớt phách">−</button><b>${+c.beats || 0} ph</b><button data-gb="1" aria-label="Thêm phách">+</button><button data-gb="x" aria-label="Xoá hợp âm">✕</button></div></div>`).join('')}
          <button class="gadd" data-ga="addch">+ Hợp âm</button></div>
      </div>`;
    }).join('');
    return `<datalist id="ed-marks">${MARKS.map(m => `<option value="${m}">`).join('')}</datalist>
      <div class="gpick"><label>Ô lấy đà<select data-gp="pickup"><option value="0">Không có</option>${Array.from({ length: Math.max(1, b0 - 1) }, (_, k) => k + 1).map(k => `<option value="${k}" ${+G.chart.pickup === k ? 'selected' : ''}>${k} phách</option>`).join('')}</select></label>
        ${+G.chart.pickup ? `<input class="gpc" data-gp="pchord" value="${esc(G.chart.pickupChords[0]?.c || '')}" placeholder="Hợp âm lấy đà (tuỳ chọn)">` : ''}</div>
      ${secs || '<p class="muted">Chưa có đoạn nào — chọn bên dưới để bắt đầu.</p>'}
      <div class="gnew"><span>Thêm đoạn:</span>${MARKS.slice(0, 9).map(m => `<button data-gnew="${m}">${m}</button>`).join('')}<button data-gnew="">Khác…</button></div>`;
  }
  const drawGrid = (focus) => { const el = $('#ed-grid', view); el.innerHTML = gridHTML(); if (focus) { const f = el.querySelector(focus); f?.focus(); f?.select?.(); } };
  const setMode = (m) => {
    if (m === G.mode) return;
    const ts = $('#ed-ts', view).value;
    if (m === 'text') $('#ed-text', view).value = chartToText(G.chart, parseTS(ts).beats);
    else { G.chart = textToChart($('#ed-text', view).value, parseTS(ts).beats); G.chart.pickupChords ||= []; G.chart.sections.forEach(x => { x.chords ||= []; }); }
    G.mode = m; localStorage.setItem('br.edmode', m); showMode(); drawPrev();
  };
  const showMode = () => { $('#ed-grid', view).hidden = G.mode !== 'grid'; $('#ed-textwrap', view).hidden = G.mode !== 'text'; $$('[data-edm]', view).forEach(b => b.classList.toggle('active', b.dataset.edm === G.mode)); if (G.mode === 'grid') drawGrid(); };
  $('#ed-text', view).value = chartToText(G.chart, parseTS(song.timeSig).beats);
  const touched = () => { dirty = true; clearTimeout(G.t); G.t = setTimeout(() => { drawPrev(); restartHere(); }, 250); };
  $('#ed-grid', view).addEventListener('input', (e) => {
    const sec = G.chart.sections[+e.target.closest('[data-si]')?.dataset.si];
    if (e.target.dataset.gc === 'c') { const c = sec.chords[+e.target.closest('[data-ci]').dataset.ci]; c.c = e.target.value.trim(); }
    else if (e.target.dataset.g === 'name') sec.name = e.target.value;
    else if (e.target.dataset.g === 'bpm') { const v = +e.target.value; if (v > 0) sec.bpm = v; else delete sec.bpm; }
    else if (e.target.dataset.g === 'bars') sec.bars = Math.max(0, Math.round(+e.target.value || 0));
    else if (e.target.dataset.gp === 'pchord') G.chart.pickupChords = e.target.value.trim() ? [{ c: e.target.value.trim(), beats: +G.chart.pickup }] : [];
    else return;
    touched();
  });
  $('#ed-grid', view).addEventListener('change', (e) => {
    if (e.target.dataset.g === 'timeSig') { const sec = G.chart.sections[+e.target.closest('[data-si]').dataset.si]; if (e.target.value) sec.timeSig = e.target.value; else delete sec.timeSig; drawGrid(); touched(); }
    if (e.target.dataset.gp === 'pickup') { G.chart.pickup = +e.target.value; G.chart.pickupChords = G.chart.pickup ? G.chart.pickupChords.slice(0, 1).map(x => ({ ...x, beats: G.chart.pickup })) : []; drawGrid(); touched(); }
    if (e.target.dataset.gc === 'c') { const v = e.target.value.trim(); e.target.value = v ? v[0].toUpperCase() + v.slice(1) : v; e.target.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  $('#ed-grid', view).addEventListener('keydown', (e) => { // Enter in a chord box → next chord box (new one at the end)
    if (e.key !== 'Enter' || e.target.dataset.gc !== 'c') return; e.preventDefault();
    const si = +e.target.closest('[data-si]').dataset.si, ci = +e.target.closest('[data-ci]').dataset.ci; const sec = G.chart.sections[si];
    if (ci === sec.chords.length - 1) { sec.chords.push({ c: '', beats: bpbOf(sec) }); touched(); }
    drawGrid(`[data-si="${si}"] [data-ci="${ci + 1}"] input`);
  });
  $('#ed-grid', view).addEventListener('click', (e) => {
    const nw = e.target.closest('[data-gnew]');
    if (nw) { let name = nw.dataset.gnew; if (!name) { name = prompt('Tên đoạn', '') || ''; if (!name.trim()) return; }
      const same = G.chart.sections.filter(x => (x.name || '').replace(/\s*\d+$/, '') === name).length; const prev = [...G.chart.sections].reverse().find(x => (x.name || '').replace(/\s*\d+$/, '') === name);
      G.chart.sections.push(prev && confirm(`Chép hợp âm từ “${prev.name}” trước đó?`) ? { ...JSON.parse(JSON.stringify(prev)), name: same ? `${name} ${same + 1}` : name } : { name: same && /verse|chorus/i.test(name) ? `${name} ${same + 1}` : name, chords: [{ c: '', beats: bpbOf() }] });
      const si = G.chart.sections.length - 1; drawGrid(`[data-si="${si}"] [data-ci="0"] input`); touched(); return; }
    const gb = e.target.closest('[data-gb]');
    if (gb) { const si = +gb.closest('[data-si]').dataset.si, ci = +gb.closest('[data-ci]').dataset.ci; const sec = G.chart.sections[si]; const c = sec.chords[ci];
      if (gb.dataset.gb === 'x') sec.chords.splice(ci, 1);
      else { const d = +gb.dataset.gb; const step = (+c.beats || 0) + d * ((+c.beats || 0) <= 1 && d < 0 || (+c.beats || 0) < 1 ? 0.5 : 1); c.beats = Math.max(0.5, Math.min(32, step)); }
      drawGrid(); touched(); return; }
    const ga = e.target.closest('[data-ga]'); if (!ga) return;
    const si = +ga.closest('[data-si]').dataset.si; const L2 = G.chart.sections; const a = ga.dataset.ga;
    if (a === 'addch') { L2[si].chords.push({ c: '', beats: bpbOf(L2[si]) }); drawGrid(`[data-si="${si}"] [data-ci="${L2[si].chords.length - 1}"] input`); touched(); return; }
    if (a === 'up' && si > 0) [L2[si - 1], L2[si]] = [L2[si], L2[si - 1]];
    if (a === 'down' && si < L2.length - 1) [L2[si + 1], L2[si]] = [L2[si], L2[si + 1]];
    if (a === 'dup') L2.splice(si + 1, 0, JSON.parse(JSON.stringify(L2[si])));
    if (a === 'del') { if (!confirm(`Xoá đoạn “${L2[si].name || 'không tên'}”?`)) return; L2.splice(si, 1); }
    drawGrid(); touched();
  });
  view.addEventListener('click', (e) => { const m = e.target.closest('[data-edm]'); if (m) setMode(m.dataset.edm); });
  let dirty = false;
  // compare edits against the form's own reading of the opened version (chart text round-trip normalizes formatting), so merges only carry real changes
  if (!draft && startFrom) base.song = { ...get(), updatedAt: startFrom.updatedAt };

  /* ---- metronome: follows the chart's tempo/meter map; tap a bar to start there ---- */
  const mm = new GridMetronome(get()); mm.accentOn = true;
  const M = { fromT: null, loop: false, speed: 1, prev: null, raf: 0, sec: -1 };
  const tl = () => mm.tl;
  const barLabel = (b) => !b ? '–' : b.pickup ? 'Lấy đà' : 'Ô ' + b.n;
  const secOf = (b) => b && b.sec >= 0 ? tl().sections[b.sec] : null;
  const ui = () => {
    const s = get(); const r = mm.rate;
    $('#edm-bpm', view).textContent = s.bpm ? Math.round(s.bpm * M.speed * 10) / 10 : '–';
    $('#edm-bpml', view).textContent = M.speed !== 1 ? Math.round(M.speed * 100) + '%' : r !== 1 ? 'click ' + RATES.find(x => x[0] === r)?.[1] : 'BPM';
    $('#edm-ci', view).textContent = s.countIn ? s.countIn + ' ô' : 'tắt';
    const fb = M.fromT == null ? null : barAt(tl(), M.fromT);
    $('#edm-from', view).textContent = fb ? barLabel(fb).toLowerCase() + (secOf(fb) ? ' · ' + secOf(fb).name : '') : 'đầu bài';
    $('#edm-loop', view).textContent = M.loop ? 'bật' : 'tắt'; $('[data-m="loop"]', view).classList.toggle('on', M.loop);
    $('#edm-acc', view).textContent = mm.accentOn ? 'bật' : 'tắt';
    $$('[data-speed]', view).forEach(b => b.classList.toggle('active', +b.dataset.speed === Math.round(M.speed * 100)));
    $$('[data-rate]', view).forEach(b => b.classList.toggle('active', Math.abs(+b.dataset.rate - r) < 1e-6));
    $('#edmm', view).classList.toggle('alt', M.speed !== 1 || r !== 1);
  };
  const dots = (beats, on = -1) => { const el = $('#edm-dots', view); if (el.children.length !== beats) el.innerHTML = Array.from({ length: beats }, (_, i) => `<i class="${i ? '' : 'a'}"></i>`).join(''); [...el.children].forEach((d, i) => d.classList.toggle('on', i === on)); };
  const startT = () => { const t = tl(); const first = t.pickup ? t.pickup.t : 0; return M.fromT == null ? first : M.fromT; };
  const loopRange = () => { const b = barAt(tl(), Math.max(startT(), 0)); const sc = secOf(b); return sc ? [sc.t, sc.t + sc.dur] : [startT(), tl().end]; };
  function play(fromT = startT(), withCount = true) {
    const s = get(); if (!s.bpm) { toast('Nhập BPM trước (hoặc bấm Tap theo bài)'); $('#ed-bpm', view).focus(); return; }
    const free = !s.chart.sections.length; // no chords yet → plain click in the song's meter (4/4 → 1 2 3 4…)
    unlockAudio(); mm.stop(); mm.setSong(s); mm.setScale(M.speed);
    let t0 = fromT; const n = withCount ? s.countIn : 0;
    if (n) { const b = barAt(tl(), Math.max(fromT, tl().pickup ? tl().pickup.t : 0)); t0 = fromT - n * b.full * b.beatDur; }
    mm.endT = free ? null : M.loop ? loopRange()[1] : tl().end;
    mm.start(t0); mm.scale = M.speed; M.counting = n ? fromT : null;
    const g = $('[data-m="go"]', view); g.innerHTML = ICON.pause; g.classList.add('on');
    cancelAnimationFrame(M.raf); M.raf = requestAnimationFrame(frame);
  }
  function stop() { mm.stop(); cancelAnimationFrame(M.raf); M.prev?.setTime(null); const g = $('[data-m="go"]', view); g.innerHTML = ICON.play; g.classList.remove('on'); dots(tl().first.ts.beats); }
  function frame() {
    M.raf = requestAnimationFrame(frame);
    const t = mm.now();
    for (const b of mm.popBeats()) dots(b.beats, b.beat);
    if (M.counting != null && t < M.counting) { $('#edm-bar', view).textContent = 'Đếm vào'; $('#edm-sec', view).textContent = ''; M.prev?.setTime(null); return; }
    const b = barAt(tl(), t); const sc = secOf(b);
    $('#edm-bar', view).textContent = barLabel(b); $('#edm-sec', view).textContent = sc ? sc.name + (sc.bpm !== tl().first.bpm || sc.tempoChange ? ` · ${sc.bpm}` : '') : '';
    M.prev?.setTime(t);
    if (mm.endT != null && t >= mm.endT - 1e-3) { if (M.loop) play(loopRange()[0], false); else stop(); }
  }
  // tempo/chart edits while running: restart at the current bar so it stays musical
  const restartHere = () => { if (!mm.running) { mm.setSong(get()); return; } const t = mm.now(); const b = barAt(tl(), Math.max(t, tl().pickup ? tl().pickup.t : 0)); mm.setSong(get()); const nb = tl().bars.find(x => x.n === b.n); if (!nb && b.n >= 1 && !tl().bars.length) { const f = tl().first; play((b.n - 1) * f.ts.beats * 60 / f.bpm, false); return; } play(nb ? nb.t : (tl().pickup?.t ?? startT()), false); };
  const setBpm = (v) => { v = Math.max(20, Math.min(320, Math.round(v * 2) / 2)); $('#ed-bpm', view).value = v; dirty = true; drawPrev(); restartHere(); ui(); };
  const tapT = new TapTempo(8);

  const drawPrev = () => {
    const s = get();
    M.prev = s.chart.sections.length ? renderChart($('#ed-prev', view), { ...s, offset: 0 }, { header: true, onBarClick: (bar, fromT) => { M.fromT = fromT; ui(); if (mm.running) play(fromT); else toast('Metronome sẽ chạy từ ' + (bar ? 'ô ' + bar : 'ô lấy đà') + ' — bấm ▶'); } }) : null;
    if (!M.prev) $('#ed-prev', view).innerHTML = '<p class="muted">Gõ hợp âm ở trên để xem trước.</p>';
    if (!mm.running) { mm.setSong(s); dots(tl().first.ts.beats); }
    ui();
  };
  drawPrev(); showMode();
  let tPrev = 0;
  view.addEventListener('input', (e) => { if (e.target.id === 'edm-vol' || e.target.closest('#ed-grid')) return; dirty = true; clearTimeout(tPrev); tPrev = setTimeout(() => { drawPrev(); if (e.target.id !== 'ed-ci') restartHere(); }, 300); });
  $('#ed-ts', view).addEventListener('change', () => { if (G.mode === 'grid') drawGrid(); drawPrev(); restartHere(); });
  $('#edm-vol', view).addEventListener('input', (e) => mm.setVol(+e.target.value));
  view.addEventListener('click', (e) => {
    const ins = e.target.closest('[data-ins]');
    if (ins) {
      const ta = $('#ed-text', view); const v = ins.dataset.ins; const p = ta.selectionStart ?? ta.value.length;
      const pre = ta.value.slice(0, p), post = ta.value.slice(p);
      const txt = v.startsWith('[') ? (pre && !pre.endsWith('\n') ? '\n' : '') + v + '\n' : (pre && !/\s$/.test(pre) && v !== ':2' ? ' ' : '') + v + (v === ':2' ? '' : ' ');
      ta.value = pre + txt + post; ta.focus(); ta.selectionStart = ta.selectionEnd = p + txt.length; dirty = true; drawPrev(); return;
    }
    const b = e.target.closest('[data-m],[data-speed],[data-rate]'); if (!b) return;
    if (b.dataset.speed) { M.speed = +b.dataset.speed / 100; if (mm.running) mm.setScale(M.speed); ui(); return; }
    if (b.dataset.rate) { mm.setRate(parseRate(b.dataset.rate)); ui(); return; }
    const a = b.dataset.m; const s = get();
    if (a === 'go') mm.running ? stop() : play();
    if (a === 'more') $('#edmm', view).classList.toggle('open');
    if (a === '-' || a === '+') setBpm((s.bpm || 120) + (a === '+' ? 1 : -1));
    if (a === 'half') setBpm(s.bpm >= 120 ? s.bpm / 2 : s.bpm * 2);
    if (a === 'tap') { unlockAudio(); const v = tapT.tap(); b.textContent = v ? 'Tap ' + v : 'Tap…'; clearTimeout(M.tapT); M.tapT = setTimeout(() => { b.textContent = 'Tap'; }, 2200); if (v) setBpm(v); }
    if (a === 'from0') { M.fromT = null; ui(); if (mm.running) play(); }
    if (a === 'loop') { if (!tl().bars.length) { toast('Lặp đoạn cần có hợp âm theo đoạn'); return; } M.loop = !M.loop; ui(); if (mm.running) mm.endT = M.loop ? loopRange()[1] : tl().end; }
    if (a === 'ci-' || a === 'ci+') { $('#ed-ci', view).value = Math.max(0, Math.min(16, s.countIn + (a === 'ci+' ? 1 : -1))); dirty = true; ui(); }
    if (a === 'acc') { mm.accentOn = !mm.accentOn; ui(); }
  });

  /* ---- newer version from a bandmate? ---- */
  const fresh = $('#ed-fresh', view);
  const checkFresh = () => C.refreshShared().then(() => {
    const r = C.sharedRow(song.id || id); if (!r || !base.at || Date.parse(r.updated_at) <= Date.parse(base.at)) return;
    if (!dirty && !draft) { route(); return; } // nothing typed yet → just show the latest
    fresh.hidden = false; fresh.innerHTML = `<b>${esc(r.author || 'Thành viên khác')}</b> vừa gửi bản mới lúc ${fmtWhen(r.updated_at)}. Khi bạn bấm Lưu & gửi, phần bạn sửa sẽ được gộp vào bản của họ. <button class="pill" data-fresh>Bỏ phần của tôi, xem bản mới</button>`;
  }).catch(() => {});
  if (!isNew) checkFresh();
  fresh.addEventListener('click', (e) => { if (!e.target.closest('[data-fresh]')) return; const d = C.drafts(); delete d[id]; localStorage.setItem('br.drafts', JSON.stringify(d)); localStorage.setItem('br.cloud.queue', JSON.stringify(C.queued().filter(x => x !== id))); route(); });
  const onMerged = (e) => { if (e.detail.id !== (song.id || id)) return; const c = e.detail.clash.map(f => C.FIELD_LABEL[f] || f); toast(`Đã gộp với bản của ${e.detail.by || 'thành viên khác'}` + (c.length ? ` — phần ${c.join(', ')} lấy theo bản của bạn` : ''), 6000); };
  window.addEventListener('br-cloud-merged', onMerged);

  $('#ed-save', view).onclick = async (e) => {
    const s = get(); if (!s.title) { toast('Nhập tên bài'); $('#ed-title', view).focus(); return; }
    if (!s.id) { s.id = slugId(s.title); s.createdBy = s.createdBy || C.myName(); }
    const saved = C.saveDraft(s, base); song.id = saved.id; song.createdBy = saved.createdBy;
    e.target.disabled = true; e.target.textContent = 'Đang gửi…';
    try { const n = await C.pushQueued(); toast(n ? '✓ Đã gửi — cả band thấy trong “Chờ duyệt”' : navigator.onLine ? 'Đã lưu' : 'Đã lưu trên máy — sẽ tự gửi khi có mạng'); dirty = false; fresh.hidden = true;
      const r = C.sharedRow(saved.id); if (r) { base.song = r.song; base.at = r.updated_at; } }
    catch (err) { toast('Đã lưu trên máy. Chưa gửi được: ' + err.message, 4500); }
    e.target.disabled = false; e.target.textContent = 'Lưu & gửi';
    if (isNew) history.replaceState(history.state, '', '#/edit/' + encodeURIComponent(saved.id));
  };
  return () => { stop(); window.removeEventListener('br-cloud-merged', onMerged); };
}

/* ---------------- view: song (sheet + mixer) ---------------- */
function setlistNav(q) {
  if (!q.sl) return null;
  const sl = S.setlistById(q.sl); if (!sl) return null;
  const items = songItems(sl); const i = +q.i || 0;
  const mk = (j) => items[j] && S.songById(items[j].songId) ? { href: `#/song/${encodeURIComponent(items[j].songId)}?sl=${encodeURIComponent(sl.id)}&i=${j}&tab=${q.tab || ''}`, song: S.songById(items[j].songId) } : null;
  const idx = sl.items.indexOf(items[i]); const after = sl.items[idx + 1];
  const brk = after?.type === 'break' ? after : null;
  return { sl, i, count: items.length, item: items[i], prev: mk(i - 1), next: mk(i + 1), brk };
}

function viewSong(view, id, q) {
  const song = S.songById(id);
  if (!song) { view.dataset.missing = '1'; view.innerHTML = `<header class="bar"><button class="icon-btn" aria-label="Quay lại" data-act="back">${ICON.back}</button><h1>Không tìm thấy bài</h1></header><div class="content"><div class="empty">Đang đồng bộ… nếu bài vừa được thêm, chờ vài giây.</div></div>`; bindCommon(view); return; }
  delete view.dataset.missing;
  const nav = setlistNav(q);
  const prefs = S.getPrefs();
  const liveOn = L.isActive();
  const ts = parseTimeSig(song.timeSig);
  const hasStems = hasAudio(song); const tmode = tracksMode(song);
  let tab = q.tab === 'mix' && hasStems ? 'mix' : 'sheet';
  const key0 = nav?.item?.key || song.key;

  view.innerHTML = `
    <header class="bar">
      <button class="icon-btn" aria-label="Quay lại" data-act="back" data-to="${nav ? '#/setlist/' + encodeURIComponent(nav.sl.id) : '#/songs'}">${ICON.back}</button>
      <div class="bar-title"><h1>${esc(song.title)}</h1><small>${nav ? `${nav.i + 1}/${nav.count} · ${esc(nav.sl.name)}` : esc(song.artist || '')}</small></div>
      <span class="beat-dot" id="beatdot"></span>
    </header>
    <div class="chips">
      ${key0 ? `<span class="chip key trchip" title="Transpose theo semitone (chỉ trên máy này)"><i>Key</i><b id="trkey">${esc(transposeKeyName(key0, 0))}</b><span class="trsep"></span><button data-tr="-1" aria-label="Hạ 1 semitone">−</button><b id="trst" class="trst">0 st</b><button data-tr="1" aria-label="Nâng 1 semitone">+</button><button class="trreset" data-tr="0" hidden aria-label="Về key gốc">↺</button></span>` : ''}
      ${song.bpm ? `<span class="chip" title="${esc(tempoLabel(ts, song.bpm))}"><i>BPM</i>${song.bpm}${isCompound(ts) ? `<small class="bpmu">♩. ${dottedBpm(song.bpm)}</small>` : ''}</span>` : ''}
      <span class="chip"><i>Nhịp</i>${ts.beats}/${ts.unit}</span>
      ${C.canEdit() && !liveOn ? `<a class="chip editchip" href="#/edit/${encodeURIComponent(song.id)}">${ICON.pencil}Sửa hợp âm & lời</a>` : ''}
      ${song.bpm && !liveOn ? `<span class="chip cichip" title="Số ô đếm vào khi tập (chỉ trên máy này)"><i>Đếm vào</i><button data-cic="-1" aria-label="Bớt">−</button><input id="cichipv" aria-label="Số ô đếm vào" type="number" inputmode="numeric" min="0" max="16" step="1"><button data-cic="1" aria-label="Thêm">+</button><i>ô</i></span>` : ''}
      ${(() => { const tm = tempoMarkers(song); return tm.length > 1 ? `<span class="chip tmk"><i>Đổi</i>${tm.slice(1).map(x => `ô ${x.bar}: ${x.bpm} · ${x.timeSig}`).join(' → ')}</span>` : ''; })()}
      ${nav ? `<button class="chip chainbtn ${S.getPrefs().chain ? 'on' : ''}" data-act="chain"><i>Chạy liền</i>${S.getPrefs().chain ? 'Bật' : 'Tắt'}</button>` : ''}
      ${songLen(song) ? `<span class="chip" title="${esc(durSrcLabel(songEstimate(song).src))}"><i>Dài</i>${songEstimate(song).src === 'chart' ? '≈ ' : ''}${fmtDurS(songLen(song))}</span>` : ''}
      ${nav?.item?.note ? `<span class="chip note">${esc(nav.item.note)}</span>` : ''}
    </div>
    ${liveOn ? `<div class="livebar" id="livebar"></div>` : ''}
    ${hasStems ? `<div class="seg" role="tablist"><button data-tab="sheet">Sheet</button><button data-tab="mix">${tmode ? 'Backing' : 'Tập với stems'}</button></div>` : ''}
    <section class="pane sheet-pane">
      <div class="sheet-tools">
        <button class="icon-btn sm" data-z="-1" aria-label="Thu nhỏ">${ICON.zout}</button>
        <button class="icon-btn sm" data-z="1" aria-label="Phóng to">${ICON.zin}</button>
        <button class="icon-btn sm ${prefs.darkSheet ? 'on' : ''}" data-act="dark" aria-label="Sheet đen tuyền">${ICON.moon}</button>
        <div class="viewseg">${song.chart?.sections?.length ? '<button data-vm="chords">Hợp âm</button>' : ''}${song.sheets?.length ? '<button data-vm="sheet">Sheet</button>' : ''}<button data-vm="lyrics">Lời</button></div>
        ${song.notes ? `<span class="sheet-note">${esc(song.notes)}</span>` : ''}
        <span class="mixwrap"><button class="icon-btn sm" data-act="mix3" aria-label="Mixer: Click · Backing · Sheet">${ICON.mixer}</button><div class="mixpop" id="mix3" hidden><h5>Mixer</h5><div></div></div></span>
      </div>
      ${song.bpm ? `<div class="mmet" id="mmet"><div class="dots">${Array.from({ length: ts.beats }, (_, i) => `<i class="${i ? '' : 'a'}"></i>`).join('')}</div>
        <button class="bpmv" data-mm="open" aria-label="Chỉnh tempo"><span id="mmbpm">${song.bpm}</span><small id="mmrate">BPM</small></button>
        <span class="ext"><button data-mm="-" aria-label="Giảm">−</button><button data-mm="+" aria-label="Tăng">+</button><button class="tapb" data-mm="tap">Tap</button>
          <button class="tapb rate" data-mm="rate" data-r="0.5" title="Click mỗi 2 phách">÷2</button><button class="tapb rate" data-mm="rate" data-r="2" title="Click gấp đôi (móc đơn)">×2</button><button class="tapb rate" data-mm="rate" data-r="1/3" title="Click mỗi 3 phách — 6/8, 12/8 theo nốt đen chấm">÷3</button><button class="tapb rate" data-mm="rate" data-r="3" title="Click chia 3 (chùm ba)">×3</button><button class="tapb cib" data-mm="ci" title="Số ô đếm vào khi tập (chỉ trên máy này)">Đếm <b id="mmci"></b></button></span>
        <button class="mgo" data-mm="go" aria-label="Bật metronome">${ICON.play}</button></div>` : ''}
      <div class="preroll" id="preroll" hidden></div>
      <div class="sheet-wrap"><div class="sheet ${prefs.darkSheet ? 'dark' : ''}" id="sheet"></div></div>
      <label class="mynote"><span>Ghi chú của tôi</span><textarea rows="2" placeholder="VD: vào chorus 2 đổi tiếng clean…">${esc(S.getNote(song.id))}</textarea></label>
    </section>
    ${hasStems ? `<section class="pane mix-pane" id="mix">
      <div class="loading" id="mixload"><div class="spinner"></div><span>Đang nạp backing track…</span><div class="pbar"><i style="width:0%"></i></div></div>
    </section>` : ''}
    ${hasStems ? `<div class="mini" id="mini">
        <button class="play-sm" data-act="toggle">${ICON.play}</button>
        <div class="mini-mid"><div class="mini-time"><span id="mcur">0:00</span><span id="mdur">${fmtT(song.duration)}</span></div><div class="mini-bar" id="mbar"><i></i></div></div>
        <button class="icon-btn sm" data-tab="mix" aria-label="Mixer">${ICON.list}</button>
      </div>` : ''}
    ${nav ? `<nav class="songnav">
      ${nav.prev ? `<a href="${nav.prev.href}" class="sn prev">${ICON.prev}<span><small>Trước</small>${esc(nav.prev.song.title)}</span></a>` : '<span></span>'}
      ${nav.next ? `<a href="${nav.next.href}" class="sn next"><span><small>Tiếp theo${nav.brk ? ` · sau nghỉ ${+nav.brk.bars || 0} ô` : ''}</small>${esc(nav.next.song.title)}</span>${ICON.next}</a>` : '<span></span>'}
    </nav>` : ''}`;
  bindCommon(view);

  // sheet
  const sheetEl = $('#sheet', view);
  let zoom = +localStorage.getItem('br.zoom') || 100;
  const applyZoom = () => { sheetEl.style.width = zoom + '%'; };
  applyZoom();
  const trKey = 'br.tr.' + song.id; const baseSemis = nav?.item?.key && song.key ? semitonesBetween(song.key, nav.item.key) : 0;
  let userSemis = +localStorage.getItem(trKey) || 0;
  let semis = baseSemis + userSemis, key = transposeKeyName(nav?.item?.key || song.key, userSemis);
  const ctx = { ctrls: [], mm: new GridMetronome(song), song, off: +song.offset || 0 };
  let startT = buildTimeline(song).pickup ? buildTimeline(song).pickup.t : 0;
  const viewMode = () => { const v = localStorage.getItem('br.viewmode') || 'chords'; const hasC = !!song.chart?.sections?.length, hasS = !!song.sheets?.length;
    if (v === 'lyrics') return 'lyrics'; if (v === 'sheet' && hasS) return 'sheet'; if (hasC) return 'chords'; if (hasS) return 'sheet'; return 'lyrics'; };
  let drawSeq = 0; // a slow sheet render (VexFlow, score file) must not land on top of a view picked after it
  const drawLyrics = () => {
    drawSeq++; sheetEl._tok = Symbol();
    const fs = +localStorage.getItem('br.lyfs') || 20; const bl = parseLyrics(song.lyrics);
    if (!song.lyrics?.trim()) { sheetEl.innerHTML = `<div class="lyr-empty"><p>Bài này chưa có lời.</p>${C.canEdit() && !liveOn ? `<a class="btn small primary" href="#/edit/${encodeURIComponent(song.id)}?focus=lyrics">＋ Thêm lời</a>` : '<small>Admin hoặc thành viên có quyền soạn có thể thêm lời.</small>'}</div>`; ctx.ctrls = []; return; }
    sheetEl.innerHTML = `<div class="lyr" style="--lyfs:${fs}px"><div class="lyr-tools">${C.canEdit() && !liveOn ? `<a class="btn small" href="#/edit/${encodeURIComponent(song.id)}?focus=lyrics">✎ Sửa lời</a>` : ''}<button class="icon-btn sm" data-lyfs="-2" aria-label="Chữ nhỏ hơn">A−</button><button class="icon-btn sm" data-lyfs="2" aria-label="Chữ lớn hơn">A+</button></div>${bl.map((b, i) => `<section class="lyr-sec" data-sec="${i}">${b.name ? `<h3>${esc(b.name)}</h3>` : ''}${b.lines.map(l => l ? `<p>${esc(l)}</p>` : '<p class="gap"></p>').join('')}</section>`).join('')}</div>`;
    ctx.ctrls = [lyricsController(sheetEl, song)];
  };
  const drawSheets = () => { if (viewMode() === 'lyrics') { drawLyrics(); return Promise.resolve(); } const my = ++drawSeq; return renderSheets(sheetEl, song, { mode: viewMode(), chart: { semis, targetKey: key, onBarClick: (bar, fromT) => {
    if (L.isActive() && L.live.state.role === 'leader') { // leader: cue the whole band to this bar
      if ((player?.playing && playerSongId === song.id) || ctx.mm.running) { toast('Dừng trước, rồi chọn ô để cả band vào từ ô đó'); return; }
      L.command('cue', { songId: song.id, sl: nav?.sl.id, i: nav?.i, pos: ctx.off + fromT });
      return;
    }
    unlockAudio();
    const hasBacking = !!$('[data-act="toggle"]', view);
    const fromHere = () => { player.seek(Math.max(0, ctx.off + fromT)); if (!player.playing) { player.play(); if (player.playing) ctx.chainLocal({ pos: player.startPos, at: L.serverForCtx(player.startCtx) }); } toast('▶ Từ ô ' + (bar || 'lấy đà')); };
    if (hasBacking) { // backing track: jump there and play (count-in as set)
      if (ctx.mm.running) ctx.mmStop();
      if (player && playerSongId === song.id && player.duration) { fromHere(); return; }
      ensurePlayer().then(() => { if (player?.duration && playerSongId === song.id) fromHere(); }); return;
    }
    startT = fromT; mmStart(); toast('▶ Từ ô ' + (bar || 'lấy đà')); // no backing: metronome + Count from this bar
  } } }).then(c => { if (my === drawSeq) ctx.ctrls = c; }); };
  drawSheets();
  // sheet sound (score sheets): slashes = soft shaker, notes = mellow e-piano — follows the same clock as the playhead
  const scoreSheet = (song.sheets || []).find(x => (x.type || (/\.json$/i.test(x.file) ? 'score' : '')) === 'score');
  if (scoreSheet) S.getFileResponse(scoreSheet.file).then(r => r?.json()).then(sc => { if (!sc || ctx.disposed) return; ctx.voice = new SheetVoice(sc); ctx.voice.setVol(mixLevel('sheet')); mix3ui(); }).catch(() => {});
  // Count is generated by the app from the chord chart (unless a Count file was uploaded): section names + 1 2 3 4, on the in-ear route
  if (song.chart?.sections?.length && song.bpm) { ctx.countVoice = new CountVoice(song); ctx.countVoice.setVol(mixLevel('count')); }
  const applyMix = (k, v) => {
    if (k === 'click') { ctx.mm.setVol(v); if (player && playerSongId === song.id) { player.clickVol = v; player.applyGains(); } }
    if (k === 'sheet') ctx.voice?.setVol(v);
    if (k === 'count') { ctx.countVoice?.setVol(v); if (player && playerSongId === song.id) { for (const st of player.stems.filter(x => x.name === 'count')) { st.vol = v; st.mute = !!ctx.countVoice || v === 0; } player.applyGains(); } } // the app's own Count replaces an uploaded Count file
    if (k === 'backing' && player && playerSongId === song.id) { const bk = player.stems.filter(x => x.name === 'backing'); for (const st of bk.length ? bk : player.stems.filter(x => x.name !== 'count')) { st.vol = v; st.mute = v === 0; } player.applyGains(); }
  };
  ctx.applyMix = applyMix;
  const mix3ui = () => { const box = $('#mix3 > div', view); if (!box) return; const keys = [song.bpm ? 'click' : null, ctx.countVoice || song.tracks?.count ? 'count' : null, hasStems ? 'backing' : null, ctx.voice ? 'sheet' : null].filter(Boolean); renderMixer(box, keys, applyMix); };
  mix3ui(); ctx.mm.setVol(mixLevel('click'));
  view.addEventListener('click', (e) => { const b = e.target.closest('[data-act="mix3"]'); const pop = $('#mix3', view); if (b) { pop.hidden = !pop.hidden; return; } if (pop && !pop.hidden && !e.target.closest('#mix3')) pop.hidden = true; });
  const syncVm = () => { $$('[data-vm]', view).forEach(b => b.classList.toggle('on', b.dataset.vm === viewMode())); };
  syncVm();
  const showTr = () => { const k = $('#trkey', view); if (k) k.textContent = key; const st = $('#trst', view); if (st) { st.textContent = (userSemis > 0 ? '+' : '') + userSemis + ' st'; st.classList.toggle('on', !!userSemis); } const r = $('.trreset', view); if (r) r.hidden = !userSemis; };
  showTr();
  view.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tr]');
    if (t) { const d = +t.dataset.tr; userSemis = d === 0 ? 0 : userSemis + d; if (userSemis > 6) userSemis -= 12; if (userSemis < -6) userSemis += 12;
      localStorage.setItem(trKey, String(userSemis)); semis = baseSemis + userSemis; key = transposeKeyName(key0, userSemis); showTr(); ctx.ctrls = []; drawSheets(); return; }
    const f = e.target.closest('[data-lyfs]'); if (f) { localStorage.setItem('br.lyfs', String(Math.max(14, Math.min(40, (+localStorage.getItem('br.lyfs') || 20) + +f.dataset.lyfs)))); drawLyrics(); return; }
  });
  view.addEventListener('click', (e) => { const b = e.target.closest('[data-vm]'); if (!b || b.dataset.vm === viewMode()) return; localStorage.setItem('br.viewmode', b.dataset.vm); syncVm(); ctx.ctrls = []; drawSheets(); });
  // mini metronome on the sheet page — follows the song's tempo & meter map
  const mm = ctx.mm; const baseBpm = song.bpm || mm.tl.first.bpm || 120;
  const rateKey = 'br.rate.' + song.id;
  mm.rate = parseRate(localStorage.getItem(rateKey) || 1);
  ctx.curBpm = baseBpm;
  const showRate = () => {
    const r = mm.rate; const lbl = $('#mmrate', view); if (!lbl) return;
    const shown = Math.round(ctx.curBpm * mm.scale);
    $('#mmbpm', view).textContent = shown;
    lbl.textContent = r === 1 ? (mm.scale !== 1 ? Math.round(mm.scale * 100) + '%' : 'BPM') : `click ${Math.round(shown * r)}`;
    $$('#mmet .rate', view).forEach(b => b.classList.toggle('on', parseRate(b.dataset.r) === r));
    $('#mmet', view)?.classList.toggle('rated', r !== 1 || mm.scale !== 1);
  };
  ctx.showRate = showRate;
  const setRate = (r, toggle = true) => {
    if (toggle && mm.rate === r) r = 1; // tap again to go back to ×1
    mm.setRate(r);
    localStorage.setItem(rateKey, String(r));
    if (player && playerSongId === song.id) player.clickRate = r;
    showRate(); syncRateSel();
  };
  const syncRateSel = () => { const sel = $('.clickrate', view); if (sel) sel.value = String(mm.rate); };
  ctx.setRate = setRate;
  function mmStart() { if (L.live.state.role === 'leader') { leaderToggle(song, nav); return; } if (mm.running) mm.stop(); if (player?.playing) player.pause(); mm.endT = null;
    const n = songCountIn(song); let fromT = startT;
    if (n && !mm.tl.noTempo) { const b = barAt(mm.tl, Math.max(startT, mm.tl.pickup ? mm.tl.pickup.t : 0)); fromT = startT - n * b.full * b.beatDur - (ctx.countVoice && startT > 0.01 ? barAt(mm.tl, startT - 1e-6).beatDur : 0); } // + one beat for the section name before the "1"
    // from the top of a song whose backing has click bars before the intro: run those bars too (+ the beat where the name is said)
    if (!n && startT <= (mm.tl.pickup ? mm.tl.pickup.t : 0) + 0.01 && +song.preroll > 0 && ctx.countVoice?.leadIn) fromT = Math.min(fromT, -(+song.offset || 0) - (ctx.countVoice.leadIn - 0.06));
    ctx.countTo = n && startT > 0.01 ? startT : null; ctx.cueT = null;
    mm.start(fromT); $('[data-mm="go"]', view).innerHTML = ICON.pause; $('[data-mm="go"]', view).classList.add('on'); ctx.chainLocal?.({ pos: ctx.off + fromT, at: L.serverForCtx(mm.t0Ctx) }); }
  function mmStopUi() { const b = $('[data-mm="go"]', view); if (b) { b.innerHTML = ICON.play; b.classList.remove('on'); } $$('#mmet .dots i', view).forEach(d => d.classList.remove('on')); }
  function mmStop() { if (L.live.state.role === 'leader' && L.isActive()) { L.command('stop', { songId: song.id }); return; } mm.stop(); chainClear(); const b = $('[data-mm="go"]', view); if (b) { b.innerHTML = ICON.play; b.classList.remove('on'); } $$('#mmet .dots i', view).forEach(d => d.classList.remove('on')); }
  ctx.mmStop = mmStop; ctx.mmStopUi = mmStopUi;
  const mmTap = new TapTempo();
  // +/- and Tap scale the whole tempo map (song with tempo changes keeps its proportions)
  const setMmBpm = (v) => { v = Math.max(30, Math.min(300, Math.round(v))); mm.setScale(v / ctx.curBpm * 1); showRate(); };
  $('#mmet', view)?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mm]'); if (!b) return; unlockAudio();
    const a = b.dataset.mm;
    if (a === 'open') $('#mmet', view).classList.toggle('open');
    if (a === 'go') mm.running ? mmStop() : mmStart();
    if (a === '-' || a === '+') setMmBpm(Math.round(ctx.curBpm * mm.scale) + (a === '+' ? 1 : -1));
    if (a === 'tap') { const v = mmTap.tap(); if (v) setMmBpm(v); }
    if (a === 'rate') setRate(parseRate(b.dataset.r));
    if (a === 'ci') { const seq = [0, 1, 2, 4]; const cur = songCountIn(song); const n = seq[(seq.indexOf(cur) + 1) % seq.length] ?? 0; setSongCountIn(song, n); if (player && playerSongId === song.id) player.countInBars = n; ctx.showCi(); toast(n ? `Đếm vào ${n} ô khi tập bài này (chỉ máy bạn)` : 'Không đếm vào khi tập bài này'); }
  });
  ctx.showCi = () => { const v = songCountIn(song) ? songCountIn(song) + ' ô' : 'tắt'; const e = $('#mmci', view); if (e) e.textContent = v; const c = $('#cichipv', view); if (c && document.activeElement !== c) c.value = songCountIn(song); const sel = $('.countin', view); if (sel) sel.value = String(songCountIn(song)); };
  ctx.showCi();
  ctx.setCi = (n) => { n = Math.max(0, Math.min(16, Math.round(+n || 0))); setSongCountIn(song, n); if (player && playerSongId === song.id) player.countInBars = n; ctx.showCi(); };
  $('.cichip', view)?.addEventListener('click', (e) => { const b = e.target.closest('[data-cic]'); if (b) { ctx.setCi(songCountIn(song) + +b.dataset.cic); } });
  $('#cichipv', view)?.addEventListener('change', (e) => { ctx.setCi(e.target.value); e.target.blur(); });
  $('#cichipv', view)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); e.stopPropagation(); });
  showRate();
  $$('[data-z]', view).forEach(b => b.onclick = () => { zoom = Math.min(250, Math.max(60, zoom + (+b.dataset.z) * 20)); localStorage.setItem('br.zoom', zoom); applyZoom(); });
  $('[data-act="dark"]', view).onclick = (e) => { const v = !S.getPrefs().darkSheet; S.setPrefs({ darkSheet: v }); sheetEl.classList.toggle('dark', v); e.currentTarget.classList.toggle('on', v); };
  $('.mynote textarea', view).addEventListener('input', (e) => S.setNote(song.id, e.target.value));

  const setTab = (t) => {
    tab = t; view.dataset.tab = t;
    $$('.seg button', view).forEach(b => b.classList.toggle('active', b.dataset.tab === t));
    const u = new URL(location.href); const p = new URLSearchParams(location.hash.split('?')[1] || ''); p.set('tab', t);
    history.replaceState(history.state, '', '#/song/' + encodeURIComponent(song.id) + '?' + p.toString());
    if (t === 'mix') ensurePlayer();
  };
  view.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b && b !== view) setTab(b.dataset.tab); });
  view.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act="chain"]'); if (!b) return;
    const v = !S.getPrefs().chain; S.setPrefs({ chain: v });
    b.classList.toggle('on', v); b.innerHTML = `<i>Chạy liền</i>${v ? 'Bật' : 'Tắt'}`;
    toast(v ? 'Chạy liền: hết bài → đoạn nghỉ → bài sau tự vào' : 'Đã tắt chạy liền');
    if (!v) chainClear();
  });
  if (!hasStems) view.addEventListener('click', (e) => { // Leader button on songs without backing track
    if (e.target.closest('[data-act="toggle"]') && L.live.state.role === 'leader') { unlockAudio(); leaderToggle(song, nav); }
  });
  setTab(tab);
  ctx.cueT = null; ctx.countTo = null;
  songCtl = { songId: song.id, ensurePlayer: hasStems ? () => ensurePlayer() : async () => {}, nav, mm: ctx.mm,
    // ready position (bar start) chosen by the leader / where the band stopped
    setCue: (pos) => { const tl = ctx.mm.tl; const t = pos - ctx.off; if (pos == null || pos <= 0.001 || tl.noTempo || t < (tl.pickup ? tl.pickup.t : 0) - 1e-3) { ctx.cueT = null; return; } ctx.cueT = t <= (tl.pickup ? tl.pickup.t : 0) + 1e-3 ? t : barAt(tl, t).t; },
    cuePos: () => ctx.cueT == null ? null : ctx.cueT + ctx.off,
    // start the song's click so that audio position m.pos is heard at clock time m.at (count-in before it)
    startMetronomeAt: (m) => {
      const t = (m.pos || 0) - ctx.off; let fromT = t, at = L.ctxTimeForServer(m.at);
      ctx.cueT = null; ctx.countTo = t > 0.01 ? t : null; // countdown targets the chosen bar
      if (m.countIn && !ctx.mm.tl.noTempo) { const b = barAt(ctx.mm.tl, Math.max(0, t)); const d = m.countIn * b.full * b.beatDur; fromT -= d; at -= d; }
      if (ctx.mm.running) ctx.mm.stop();
      ctx.mm.silent = L.isActive() && L.live.state.role === 'leader' && !routingOn(); // routed: click goes to the in-ear outputs only
      ctx.mm.start(fromT, at);
      L.followGrid(ctx.mm, m.at, t); // members: keep the click on the room clock
      const g = $('[data-mm="go"]', view); if (g) { g.innerHTML = ICON.pause; g.classList.add('on'); }
    },
    stopMetronome: () => { ctx.mm.stop(); ctx.mmStopUi?.(); },
  };
  // local "chạy liền": after a manual start, plan the rest of the setlist
  ctx.chainLocal = (m) => { if (nav && S.getPrefs().chain && !L.isActive()) { chainClear(); planChain(song, { ...m, songId: song.id, sl: nav.sl.id, i: nav.i, chain: true }); } };
  // pin the view switcher right under the header / live bar, and the mini metronome right under it
  { const pin = () => { if (!view.isConnected) { ro?.disconnect(); removeEventListener('resize', pin); return; } const bar = $('.bar', view) || $('.bar'); const lb0 = $('#livebar', view); const lb = lb0 && getComputedStyle(lb0).position === 'sticky' ? lb0 : null; /* the docked live bar sits at the bottom */ const tools = $('.sheet-tools', view); if (!tools) return;
      const top = lb ? parseFloat(getComputedStyle(lb).top) + lb.offsetHeight + 6 : (bar ? bar.getBoundingClientRect().height : 64);
      view.style.setProperty('--tools-top', top + 'px'); view.style.setProperty('--mmet-top', (top + tools.offsetHeight + 6) + 'px'); };
    const ro = window.ResizeObserver ? new ResizeObserver(() => pin()) : null; requestAnimationFrame(pin); // after this render (no forced layout mid-render) [$('.bar', view), $('#livebar', view), $('.sheet-tools', view)].forEach(n => n && ro?.observe(n));
    addEventListener('resize', pin); }
  if (liveOn) {
    const paint = () => renderLiveBar($('#livebar', view), song, nav);
    paint();
    const onCh = () => paint();
    L.live.addEventListener('change', onCh); L.live.addEventListener('presence', onCh);
    $('#livebar', view).addEventListener('click', (e) => {
      const b = e.target.closest('[data-lv]'); if (!b) return; unlockAudio();
      const a = b.dataset.lv;
      if (a === 'sound') { L.setSound(!L.live.state.sound); if (player) player.setOutput(L.live.state.sound); }
      if (a === 'list') { location.hash = '#/sync'; }
      if (a === 'prev' && nav?.prev) leaderLoad(nav.sl.id, nav.i - 1);
      if (a === 'next' && nav?.next) leaderLoad(nav.sl.id, nav.i + 1);
      if (a === 'stop') L.command('stop', { songId: song.id, pos: 0 });
    });
    liveCleanups.push(() => { L.live.removeEventListener('change', onCh); L.live.removeEventListener('presence', onCh); });
    if (hasStems) setTimeout(() => ensurePlayer(), 50); // preload so the band is ready
  }

  // keyboard (Mac): Space = ▶/■ · ← → = previous/next song of the setlist (leader moves the whole band)
  const onKey = (e) => {
    if (e.target.closest?.('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (memberLocked()) return;
    const leader = L.isActive() && L.live.state.role === 'leader';
    if (e.code === 'Space') { e.preventDefault(); unlockAudio(); if (leader || !hasStems) { if (leader) leaderToggle(song, nav); else (ctx.mm.running ? ctx.mmStop() : $('[data-mm="go"]', view)?.click()); } else $('[data-act="toggle"]', view)?.click(); }
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && nav) {
      const nx = e.key === 'ArrowRight' ? nav.next : nav.prev; if (!nx) return; e.preventDefault();
      if (leader) leaderLoad(nav.sl.id, nav.i + (e.key === 'ArrowRight' ? 1 : -1)); else location.hash = nx.href;
    }
  };
  document.addEventListener('keydown', onKey); liveCleanups.push(() => document.removeEventListener('keydown', onKey));
  if (!hasStems) { const stopLoop = startBeatLoop(view, ctx); return () => { stopLoop(); ctx.disposed = true; ctx.voice?.dispose(); ctx.countVoice?.dispose(); liveCleanups.splice(0).forEach(f => f()); if (songCtl?.songId === song.id) songCtl = null; }; }

  // ---------- player ----------
  let built = false;
  async function ensurePlayer() {
    if (player && playerSongId === song.id) { await player._loading; if (!built && player.duration) buildMixer(); return; }
    disposePlayer();
    const p = player = makePlayer(song, (f) => { const i = $('#mixload .pbar i', view); if (i) i.style.width = Math.round(f * 100) + '%'; }); playerSongId = song.id;
    await p._loading;
    if (p !== player) return;
    if (!p.duration) { $('#mix', view).innerHTML = `<div class="empty">${navigator.onLine ? 'Không nạp được backing track.' : 'Backing track chưa tải về máy. Hãy online và đồng bộ (bật "Tải backing track" trong Cài đặt).'}</div>`; return; }
    buildMixer();
  }

  const saveMix = () => {
    if (!player) return;
    S.setMix(song.id, { clickOn: player.clickOn, clickVol: player.clickVol, stems: Object.fromEntries(player.stems.map(s => [s.name, { vol: s.vol, mute: s.mute, solo: s.solo }])) });
  };

  function buildMixer() {
    built = true;
    const p = player;
    const markers = songMarkers(song);
    const role = S.getPrefs().role;
    const roleStems = role ? p.stems.filter(s => s.name.toLowerCase().startsWith(role.replace(/s$/, ''))) : [];
    $('#mix', view).innerHTML = `
      <div class="wave-wrap"><canvas id="wave"></canvas><div class="wave-time"><span id="cur">0:00</span><span id="countin"></span><span>${fmtT(p.duration)}</span></div></div>
      ${markers.length ? `<div class="markers">${markers.map((m, i) => `<button data-mk="${i}">${esc(m.label)}${m.startBar ? `<small>ô ${m.startBar}</small>` : ''}</button>`).join('')}</div>` : ''}
      <div class="transport">
        <button class="icon-btn" data-act="start" aria-label="Về đầu">${ICON.start}</button>
        <button class="icon-btn" data-act="rew" aria-label="Lùi 5 giây">${ICON.rew}</button>
        <button class="play-lg" data-act="toggle" aria-label="Phát">${ICON.play}</button>
        <button class="icon-btn" data-act="fwd" aria-label="Tới 5 giây">${ICON.fwd}</button>
        <button class="icon-btn loop-btn" data-act="loop" aria-label="Lặp">${ICON.loop}<em id="looplbl"></em></button>
      </div>
      <div class="opts">
        <button class="pill ${p.clickOn ? 'on' : ''}" data-act="click">Click ${song.bpm ? song.bpm : ''}</button>
        <input type="range" min="0" max="1.5" step="0.01" value="${p.clickVol}" class="clickvol" aria-label="Âm lượng click" ${song.bpm ? '' : 'disabled'}>
        <select class="clickrate" aria-label="Tốc độ click">${RATES.map(([v, l]) => `<option value="${v}" ${p.clickRate === v ? 'selected' : ''}>${l}${song.bpm ? ' · ' + Math.round(song.bpm * v) : ''}</option>`).join('')}</select>
        <select class="countin" aria-label="Đếm vào">
          ${[0, 1, 2, 3, 4, 8].map(n => `<option value="${n}" ${p.countInBars === n ? 'selected' : ''}>${n ? `Đếm vào ${n} ô` : 'Không đếm vào'}${n === Math.max(0, +song.countIn || 0) ? ' (mặc định)' : ''}</option>`).join('')}
        </select>
      </div>
      <div class="quick">
        ${roleStems.length ? `<button class="pill" data-act="minus">Tắt phần của tôi (${esc(roleStems.map(s => s.label).join(', '))})</button>` : ''}
        <button class="pill ghost" data-act="reset">Reset mix</button>
      </div>
      <div class="stems">${p.stems.map((s, i) => `
        <div class="stem ${s.buffer ? '' : 'err'}" style="--c:${stemColor(s.name)}" data-i="${i}">
          <div class="stem-name"><b>${esc(s.label)}</b>${s.buffer ? '' : '<small>chưa tải</small>'}</div>
          <button class="ms m" data-ms="mute">M</button>
          <button class="ms s" data-ms="solo">S</button>
          <input type="range" min="0" max="1.5" step="0.01" value="${s.vol}" aria-label="Âm lượng ${esc(s.label)}">
        </div>`).join('')}</div>
      <p class="hint">M = tắt tiếng · S = chỉ nghe phần đó (solo). Mix được lưu riêng trên máy bạn.</p>
      ${tmode ? '<div id="outpanel"></div>' : ''}`;
    if (tmode) renderOutputPanel($('#outpanel', view), { tracks: song.tracks });

    const refreshStems = () => {
      const anySolo = p.stems.some(s => s.solo);
      $$('.stem', view).forEach(el => {
        const s = p.stems[+el.dataset.i];
        el.querySelector('.m').classList.toggle('on', s.mute);
        el.querySelector('.s').classList.toggle('on', s.solo);
        el.classList.toggle('dim', s.mute || (anySolo && !s.solo));
        el.querySelector('input').value = s.vol;
      });
      $('[data-act="click"]', view).classList.toggle('on', p.clickOn);
    };
    refreshStems();
    $('.stems', view).addEventListener('click', (e) => {
      const b = e.target.closest('[data-ms]'); if (!b) return;
      const s = p.stems[+b.closest('.stem').dataset.i];
      s[b.dataset.ms] = !s[b.dataset.ms];
      p.applyGains(); refreshStems(); saveMix();
    });
    $('.stems', view).addEventListener('input', (e) => {
      if (e.target.type !== 'range') return;
      const s = p.stems[+e.target.closest('.stem').dataset.i]; s.vol = +e.target.value; p.applyGains(); saveMix();
    });
    $('.clickvol', view).addEventListener('input', (e) => { p.clickVol = +e.target.value; p.applyGains(); saveMix(); });
    $('.clickrate', view).addEventListener('change', (e) => { const r = parseRate(e.target.value); if (ctx.setRate) ctx.setRate(r, false); else { p.clickRate = r; localStorage.setItem('br.rate.' + song.id, String(r)); } });
    $('.countin', view).addEventListener('change', (e) => { p.countInBars = +e.target.value; setSongCountIn(song, p.countInBars); ctx.showCi?.(); });

    $('#mix', view).addEventListener('click', (e) => {
      const a = e.target.closest('[data-act]')?.dataset.act;
      const mk = e.target.closest('[data-mk]');
      if (mk) {
        const i = +mk.dataset.mk; const st = markers[i].t; const en = markers[i + 1]?.t ?? p.duration;
        if (p.loop.on) p.setLoop(st, en, true); else p.seek(st);
        return;
      }
      if (!a) return;
      unlockAudio();
      if (a === 'start') p.seek(p.loop.on ? p.loop.a : 0);
      if (a === 'rew') p.seek(p.currentPos() - 5);
      if (a === 'fwd') p.seek(p.currentPos() + 5);
      if (a === 'click') { p.clickOn = !p.clickOn; refreshStems(); saveMix(); if (!song.bpm) toast('Bài chưa có BPM'); }
      if (a === 'minus') { roleStems.forEach(s => { s.mute = true; s.solo = false; }); p.applyGains(); refreshStems(); saveMix(); toast('Đã tắt phần của bạn'); }
      if (a === 'reset') { p.stems.forEach(s => Object.assign(s, { vol: 1, mute: false, solo: false })); p.applyGains(); refreshStems(); saveMix(); }
      if (a === 'loop') loopStep();
    });

    // loop: with markers -> loop current section; else A -> B -> off
    let pendingA = null;
    function loopStep() {
      const lbl = $('#looplbl', view);
      if (p.loop.on) { p.setLoop(0, 0, false); pendingA = null; }
      else if (markers.length) {
        const pos = p.currentPos();
        let i = 0; markers.forEach((m, k) => { if (m.t <= pos + 0.05) i = k; });
        p.setLoop(markers[i].t, markers[i + 1]?.t ?? p.duration, true);
        toast('Lặp đoạn: ' + markers[i].label + ' — bấm tên đoạn để đổi');
      } else if (pendingA == null) { pendingA = p.currentPos(); toast('Đã đặt điểm A — bấm lần nữa để đặt B'); }
      else { const b = p.currentPos(); if (b > pendingA + 0.3) p.setLoop(pendingA, b, true); pendingA = null; }
      lbl.textContent = p.loop.on ? '' : pendingA != null ? 'A' : '';
      updateLoopBtn();
    }
    const updateLoopBtn = () => $('.loop-btn', view)?.classList.toggle('on', p.loop.on);
    p.addEventListener('loop', updateLoopBtn);

    // waveform seek
    const cv = $('#wave', view);
    let dragging = null;
    const posFromX = (x) => { const r = cv.getBoundingClientRect(); return Math.max(0, Math.min(1, (x - r.left) / r.width)) * p.duration; };
    cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); dragging = posFromX(e.clientX); });
    cv.addEventListener('pointermove', (e) => { if (dragging != null) dragging = posFromX(e.clientX); });
    cv.addEventListener('pointerup', (e) => { if (dragging != null) { p.seek(posFromX(e.clientX)); dragging = null; } });
    cv.addEventListener('pointercancel', () => { dragging = null; });
    cv._dragPos = () => dragging;
    cv._markers = markers;
  }

  // shared transport bindings (mini + big)
  view.addEventListener('click', (e) => {
    const a = e.target.closest('[data-act="toggle"]'); if (!a) return;
    unlockAudio();
    if (ctx.mm.running) ctx.mmStop();
    if (L.live.state.role === 'leader') { leaderToggle(song, nav); return; }
    const startLocal = () => { player.play(); if (player.playing) ctx.chainLocal({ pos: player.startPos, at: L.serverForCtx(player.startCtx) }); };
    if (!player || playerSongId !== song.id) { a.classList.add('busy'); ensurePlayer().then(() => { a.classList.remove('busy'); player?.duration && startLocal(); }); return; }
    if (!player.duration) return;
    if (player.playing) { player.pause(); chainClear(); } else startLocal();
  });
  const mbar = $('#mbar', view);
  mbar?.addEventListener('click', (e) => { if (!player?.duration || playerSongId !== song.id) return; const r = mbar.getBoundingClientRect(); player.seek((e.clientX - r.left) / r.width * player.duration); });

  const stopLoop = startBeatLoop(view, ctx);
  return () => { stopLoop(); ctx.disposed = true; ctx.voice?.dispose(); ctx.countVoice?.dispose(); liveCleanups.splice(0).forEach(f => f()); if (songCtl?.songId === song.id) songCtl = null; };
}

// per-frame UI updates for the song view (time, waveform, beat flash, play state)
function startBeatLoop(view, sctx) {
  let raf = 0, lastPlaying = null;
  const dot = $('#beatdot', view); const preEl = $('#preroll', view);
  const flash = (b) => { if (dot && S.getPrefs().flash) { dot.classList.remove('flash', 'acc'); void dot.offsetWidth; dot.classList.add('flash'); if (b.beat === 0) dot.classList.add('acc'); } };
  const frame = () => {
    raf = requestAnimationFrame(frame);
    const p = player;
    // playhead on chart / score: from backing track, else from the mini metronome
    if (sctx) {
      let t = null;
      const mm = sctx.mm;
      let target = sctx.countTo;
      if (sctx.chainT != null) t = sctx.chainT();
      else if (p && p.duration && !mm.tl.noTempo && p.playing && p.isCountingIn()) { t = p.startPos + (p.ctx.currentTime - p.startCtx) - sctx.off; target = p.startPos - sctx.off; }
      else if (p && p.duration && !mm.tl.noTempo && (p.playing || p.pos > 0)) t = p.currentPos() - sctx.off;
      else if (mm.running) {
        t = mm.now();
        for (const b of mm.popBeats()) {
          let dots = $$('#mmet .dots i', view);
          if (dots.length !== b.beats) { $('#mmet .dots', view).innerHTML = Array.from({ length: b.beats }, (_, i) => `<i class="${i ? '' : 'a'}"></i>`).join(''); dots = $$('#mmet .dots i', view); }
          dots.forEach((d, i) => d.classList.toggle('on', i === b.beat)); flash(b);
          if (b.bpm !== sctx.curBpm) { sctx.curBpm = b.bpm; sctx.showRate?.(); }
        }
      }
      const running = !!((p && p.playing) || mm.running);
      if (sctx.voice) sctx.voice.tick(t, p && p.playing ? (p.rate || 1) : mm.running ? mm.scale : 1, running && t != null);
      if (sctx.countVoice) sctx.countVoice.tick(t, p && p.playing ? (p.rate || 1) : mm.running ? mm.scale : 1, running && t != null, target != null && target > 0.01 ? target : null);
      if (p && p !== sctx.mixedPlayer && p.stems?.length && playerSongId === sctx.song.id) { sctx.mixedPlayer = p; p.leadIn = sctx.countVoice?.leadIn || 0; p.ciVoiceLead = !!sctx.countVoice; for (const k of ['click', 'count', 'backing']) sctx.applyMix?.(k, mixLevel(k)); }
      if (t == null && !running && sctx.cueT != null) t = sctx.cueT; // ready position chosen by the leader
      if (target == null) target = mm.tl.pickup ? mm.tl.pickup.t : 0;
      // counting in to a chosen bar: keep the playhead parked on that bar instead of running through the bars before it
      const shown = running && t != null && target > 0.01 && t < target - 0.02 ? target : t;
      for (const c of sctx.ctrls) c.setTime(shown);
      if (L.isActive()) updateDock(sctx, t, running, target);
      // countdown before bar 1 / before the chosen bar, and "ready from bar X" while waiting for the leader
      if (preEl) {
        const tl = mm.tl;
        let html = null, key = '';
        if (running && t != null && !tl.noTempo && t < target - 0.02) {
          const b = barAt(tl, t); const left = Math.max(1, Math.ceil((target - t) / (b.full * b.beatDur) - 1e-6)); const beat = Math.floor((t - b.t) / b.beatDur + 1e-6) + 1;
          const tb = barAt(tl, target + 1e-4); key = 'c' + left + '/' + beat + '/' + tb.n;
          if (preEl.dataset.k !== key) html = `<b>ĐẾM VÀO</b><span>còn <em>${left}</em> ô</span><i>${Array.from({ length: b.beats }, (_, k) => `<u class="${k < beat ? 'on' : ''}${k ? '' : ' a'}"></u>`).join('')}</i><small>${target > 0.01 ? 'vào ô ' + tb.n + ' · ' : ''}${b.bpm} BPM · ${b.full}/${b.unit}</small>`;
        } else if (!running && sctx.cueT != null && !tl.noTempo && L.isActive()) {
          const tb = barAt(tl, sctx.cueT + 1e-4); key = 'r' + sctx.cueT;
          if (preEl.dataset.k !== key) html = `<b class="rdy">SẴN SÀNG</b><span>vào từ <em>${tb.pickup ? 'lấy đà' : 'ô ' + tb.n}</em></span><i></i><small>${L.live.state.role === 'leader' ? 'Bấm ▶ để cả band vào' : 'Chờ Leader bấm ▶'}</small>`;
        }
        if (key) { if (html != null) { preEl.dataset.k = key; preEl.innerHTML = html; } if (preEl.hidden) preEl.hidden = false; }
        else if (!preEl.hidden) { preEl.hidden = true; preEl.dataset.k = ''; }
      }
    }
    if (!p || !p.duration) return;
    const pos = p.currentPos();
    if (lastPlaying !== p.playing) {
      lastPlaying = p.playing;
      $$('[data-act="toggle"]', view).forEach(b => { b.innerHTML = p.playing ? ICON.pause : ICON.play; b.classList.toggle('playing', p.playing); });
      document.body.classList.toggle('is-playing', p.playing);
    }
    const cur = $('#cur', view); if (cur) cur.textContent = fmtT(pos);
    const mc = $('#mcur', view); if (mc) mc.textContent = fmtT(pos);
    const mb = $('#mbar i', view); if (mb) mb.style.width = (pos / p.duration * 100) + '%';
    const ci = $('#countin', view);
    for (const b of p.popBeats()) {
      flash(b);
      if (ci) ci.textContent = b.countIn ? 'Đếm: ' + (b.beat + 1) : '';
    }
    if (ci && !p.isCountingIn() && ci.textContent) ci.textContent = '';
    drawWave(view, p, pos);
  };
  raf = requestAnimationFrame(frame);
  return () => { cancelAnimationFrame(raf); document.body.classList.remove('is-playing'); if (!L.isActive()) { /* in a live show, opening another page (Live list…) never stops the band */ if (player && (!sctx || playerSongId === sctx.song.id)) player.pause(); /* never the next song's player (already scheduled) */ if (sctx?.mm.running && !sctx.mm.keepAlive) sctx.mm.stop(); } };
}

function drawWave(view, p, pos) {
  const cv = $('#wave', view); if (!cv || !p.peaks) return;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  const drag = cv._dragPos?.();
  const showPos = drag ?? pos;
  if (p.loop.on) { g.fillStyle = 'rgba(31,111,235,.12)'; const x1 = p.loop.a / p.duration * w, x2 = p.loop.b / p.duration * w; g.fillRect(x1, 0, x2 - x1, h); }
  const bins = p.peaks.length, bw = w / bins, mid = h / 2, px = showPos / p.duration * w;
  for (let i = 0; i < bins; i++) {
    const x = i * bw; const a = Math.max(0.03, p.peaks[i]) * (h * 0.46);
    g.fillStyle = x < px ? '#1F6FEB' : '#C9D4E3';
    g.fillRect(x, mid - a, Math.max(1, bw - 0.6), a * 2);
  }
  g.fillStyle = 'rgba(11,37,69,.35)';
  for (const m of cv._markers || []) { const x = m.t / p.duration * w; g.fillRect(x, 0, 1, h); }
  g.fillStyle = '#0B2545'; g.fillRect(px - 1, 0, 2, h);
}

/* ---------------- view: live (performance mode) ---------------- */
function viewLive(view, slId, i) {
  const sl = S.setlistById(slId);
  const items = sl ? songItems(sl) : [];
  if (!sl || !items.length) { location.hash = '#/setlists'; return; }
  i = Math.max(0, Math.min(items.length - 1, i));
  const it = items[i]; const song = S.songById(it.songId) || { title: '?', sheets: [] };
  const next = items[i + 1] ? S.songById(items[i + 1].songId) : null;
  const prefs = S.getPrefs();
  keepAwake(true);
  view.innerHTML = `
    <div class="live">
      <header class="live-top">
        <a class="icon-btn" href="#/setlist/${encodeURIComponent(sl.id)}" aria-label="Thoát">${ICON.close}</a>
        <div class="live-title"><span class="live-n">${i + 1}/${items.length}</span><b>${esc(song.title)}</b></div>
        <div class="live-meta">${(it.key || song.key) ? `<span class="tag key">${esc(it.key || song.key)}</span>` : ''}${song.bpm ? `<button class="tag bpm ${liveMm?.running ? 'on' : ''}" data-act="lclick">${song.bpm}<span class="beat-dot" id="ldot"></span></button>` : ''}<span class="mixwrap"><button class="icon-btn sm" data-act="mix3" aria-label="Mixer">${ICON.mixer}</button><div class="mixpop" id="mix3" hidden><h5>Mixer</h5><div></div></div></span></div>
      </header>
      ${it.note ? `<div class="live-note">${esc(it.note)}</div>` : ''}
      <div class="live-sheet"><div class="sheet ${prefs.darkSheet ? 'dark' : ''}" id="lsheet"></div>
        <div class="tapzone up" data-scroll="-1"></div><div class="tapzone down" data-scroll="1"></div></div>
      <footer class="live-foot">
        <a class="lbtn ${i ? '' : 'dis'}" aria-label="Bài trước" href="#/live/${encodeURIComponent(sl.id)}/${i - 1}">${ICON.prev}</a>
        <div class="live-next">${next ? `<small>Tiếp theo</small><b>${esc(next.title)}</b>` : '<small>Bài cuối</small><b>Hết setlist 🎉</b>'}</div>
        <a class="lbtn ${next ? '' : 'dis'}" aria-label="Bài tiếp theo" href="#/live/${encodeURIComponent(sl.id)}/${i + 1}">${ICON.next}</a>
      </footer>
    </div>`;
  const sheetEl = $('#lsheet', view);
  let lctrls = []; let lvoice = null; let lgone = false;
  const lcount = song.chart?.sections?.length && song.bpm ? new CountVoice(song) : null; lcount?.setVol(mixLevel('count'));
  renderSheets(sheetEl, song, { chart: { semis: it.key && song.key ? semitonesBetween(song.key, it.key) : 0, targetKey: it.key || song.key } }).then(c => { lctrls = c || []; });
  const lscore = (song.sheets || []).find(x => (x.type || (/\.json$/i.test(x.file) ? 'score' : '')) === 'score');
  const lmix = () => renderMixer($('#mix3 > div', view), [song.bpm ? 'click' : null, lcount ? 'count' : null, lvoice ? 'sheet' : null].filter(Boolean), (k, v) => { if (k === 'click') liveMm?.setVol(v); if (k === 'sheet') lvoice?.setVol(v); if (k === 'count') lcount?.setVol(v); });
  if (lscore) S.getFileResponse(lscore.file).then(r => r?.json()).then(sc => { if (!sc || lgone) return; lvoice = new SheetVoice(sc); lvoice.setVol(mixLevel('sheet')); lmix(); }).catch(() => {});
  lmix();
  const scroller = $('.live-sheet', view);
  view.addEventListener('click', (e) => {
    const z = e.target.closest('[data-scroll]');
    if (z) scroller.scrollBy({ top: (+z.dataset.scroll) * scroller.clientHeight * 0.8, behavior: 'smooth' });
    { const mb = e.target.closest('[data-act="mix3"]'); const pop = $('#mix3', view); if (mb) { pop.hidden = !pop.hidden; return; } if (pop && !pop.hidden && !e.target.closest('#mix3')) pop.hidden = true; }
    if (e.target.closest('[data-act="lclick"]')) {
      unlockAudio();
      if (liveMm?.running) liveMm.stop(); else { liveMm?.stop(); liveMm = new GridMetronome(song); liveMm.rate = parseRate(localStorage.getItem('br.rate.' + song.id) || 1); liveMm.setVol(mixLevel('click')); const tl = liveMm.tl; liveMm.start(tl.pickup ? tl.pickup.t : 0); }
      e.target.closest('[data-act="lclick"]').classList.toggle('on', !!liveMm?.running);
    }
  });
  if (liveMm?.running) { liveMm.stop(); liveMm = new GridMetronome(song); liveMm.start(liveMm.tl.pickup ? liveMm.tl.pickup.t : 0); }
  // swipe between songs
  let sx = null, sy = null;
  scroller.addEventListener('touchstart', (e) => { if (e.touches.length === 1) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; } }, { passive: true });
  scroller.addEventListener('touchend', (e) => {
    if (sx == null) return; const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy; sx = null;
    if (Math.abs(dx) > 80 && Math.abs(dx) > Math.abs(dy) * 1.6) location.hash = `#/live/${encodeURIComponent(sl.id)}/${i + (dx < 0 ? 1 : -1)}`.replace(/\/-1$/, '/0');
  });
  const onKey = (e) => {
    if (['ArrowRight', 'PageDown'].includes(e.key) && next) location.hash = `#/live/${encodeURIComponent(sl.id)}/${i + 1}`;
    if (['ArrowLeft', 'PageUp'].includes(e.key) && i) location.hash = `#/live/${encodeURIComponent(sl.id)}/${i - 1}`;
    if (e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); scroller.scrollBy({ top: scroller.clientHeight * 0.8, behavior: 'smooth' }); }
  };
  document.addEventListener('keydown', onKey);
  let raf = 0; const dot = $('#ldot', view);
  const frame = () => { raf = requestAnimationFrame(frame); const lt = liveMm?.running ? liveMm.now() : null; lvoice?.tick(lt, liveMm?.scale || 1, lt != null); lcount?.tick(lt, liveMm?.scale || 1, lt != null); for (const c of lctrls) c.setTime?.(lt); for (const b of (liveMm?.popBeats() || [])) if (dot) { dot.classList.remove('flash', 'acc'); void dot.offsetWidth; dot.classList.add('flash'); if (b.beat === 0) dot.classList.add('acc'); } };
  raf = requestAnimationFrame(frame);
  return () => { lgone = true; lvoice?.dispose(); lcount?.dispose(); document.removeEventListener('keydown', onKey); cancelAnimationFrame(raf); if (!location.hash.startsWith('#/live/')) { liveMm?.stop(); } };
}

/* ---------------- view: metronome ---------------- */
function viewMetronome(view, q) {
  if (+q.bpm > 0) metro.bpm = Math.max(30, Math.min(300, Math.round(+q.bpm)));
  const SIGS = ['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '12/8'];
  const SUBS = [[1, '♩'], [2, '♪♪'], [3, '3'], [4, '♬♬'], [1 / 3, '÷3 (6/8)']];
  view.innerHTML = `
    <header class="bar"><div class="bar-title"><h1>Metronome</h1><small>Click độc lập</small></div></header>
    <div class="content metro">
      <div class="beats" id="beats"></div>
      <div class="bpm-row">
        <button class="round" data-d="-1" aria-label="Giảm BPM">−</button>
        <div class="bpm-big"><input id="bpm" aria-label="BPM" type="number" inputmode="numeric" min="30" max="300" value="${metro.bpm}"><small>BPM</small></div>
        <button class="round" data-d="1" aria-label="Tăng BPM">+</button>
      </div>
      <input type="range" aria-label="BPM" id="bpmr" min="30" max="260" value="${metro.bpm}" class="wide-range">
      <div class="metro-btns">
        <button class="pill big" data-act="tap">Tap</button>
        <button class="play-xl ${metro.running ? 'playing' : ''}" data-act="mtoggle" aria-label="Bật/tắt metronome">${metro.running ? ICON.pause : ICON.play}</button>
        <button class="pill big" data-act="half">½ / ×2</button>
      </div>
      <div class="field"><span>Nhịp</span><div class="seg small">${SIGS.map(s => `<button data-sig="${s}" class="${parseTimeSig(s).beats === metro.beats && s.endsWith(metro.unit || '4') ? 'active' : ''}">${s}</button>`).join('')}</div></div>
      <div class="field"><span>Chia phách</span><div class="seg small">${SUBS.map(([n, l]) => `<button data-sub="${n}" class="${metro.sub === n ? 'active' : ''}" aria-label="Chia phách ${n}">${l}</button>`).join('')}</div></div>
      <div class="field"><span>Âm lượng</span><input type="range" min="0" max="1.5" step="0.01" value="${metro.vol}" id="mvol" aria-label="Âm lượng" class="wide-range"></div>
      <div class="field"><span>Nhấn phách 1</span><button class="pill ${metro.accent ? 'on' : ''}" data-act="acc">${metro.accent ? 'Bật' : 'Tắt'}</button></div>
    </div>`;
  const drawBeats = () => { $('#beats', view).innerHTML = Array.from({ length: metro.beats }, (_, i) => `<i class="${i === 0 && metro.accent ? 'a' : ''}"></i>`).join(''); };
  drawBeats();
  const setBpm = (v) => { v = Math.max(30, Math.min(300, Math.round(v))); metro.bpm = v; $('#bpm', view).value = v; $('#bpmr', view).value = v; };
  $('#bpm', view).addEventListener('change', (e) => setBpm(+e.target.value || 120));
  $('#bpmr', view).addEventListener('input', (e) => setBpm(+e.target.value));
  $('#mvol', view).addEventListener('input', (e) => metro.setVol(+e.target.value));
  // hold-to-repeat +/- buttons
  const holds = [];
  $$('[data-d]', view).forEach(b => {
    let t1, t2;
    const stop = () => { clearTimeout(t1); clearInterval(t2); }; holds.push(stop);
    b.addEventListener('pointerdown', () => { setBpm(metro.bpm + +b.dataset.d); t1 = setTimeout(() => { t2 = setInterval(() => setBpm(metro.bpm + +b.dataset.d), 70); }, 400); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => b.addEventListener(ev, stop));
  });
  view.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.act === 'mtoggle') { metro.toggle(); t.innerHTML = metro.running ? ICON.pause : ICON.play; t.classList.toggle('playing', metro.running); }
    if (t.dataset.act === 'tap') { unlockAudio(); const v = tapper.tap(); if (v) setBpm(v); }
    if (t.dataset.act === 'half') setBpm(metro.bpm >= 120 ? metro.bpm / 2 : metro.bpm * 2);
    if (t.dataset.act === 'acc') { metro.accent = !metro.accent; t.classList.toggle('on', metro.accent); t.textContent = metro.accent ? 'Bật' : 'Tắt'; drawBeats(); }
    if (t.dataset.sig) { const s = parseTimeSig(t.dataset.sig); metro.beats = s.beats; metro.unit = String(s.unit); if (s.unit === 8 && metro.sub === 1 && [6, 12].includes(s.beats)) { /* compound: count dotted quarter */ } $$('[data-sig]', view).forEach(x => x.classList.toggle('active', x === t)); drawBeats(); }
    if (t.dataset.sub) { metro.sub = +t.dataset.sub; $$('[data-sub]', view).forEach(x => x.classList.toggle('active', x === t)); }
  });
  let raf = 0;
  const playBtn = $('[data-act="mtoggle"]', view);
  const frame = () => {
    raf = requestAnimationFrame(frame);
    const beats = metro.popBeats(); const b = beats[beats.length - 1];
    if (b) $$('#beats i', view).forEach((d, i) => d.classList.toggle('on', i === b.beat));
    if (!metro.running) $$('#beats i.on', view).forEach(d => d.classList.remove('on'));
    // the engine can stop by itself (audio restarted after a call / lock screen): keep ▶ / ❚❚ true
    if (playBtn.classList.contains('playing') !== metro.running) { playBtn.innerHTML = metro.running ? ICON.pause : ICON.play; playBtn.classList.toggle('playing', metro.running); }
  };
  raf = requestAnimationFrame(frame);
  return () => { cancelAnimationFrame(raf); holds.forEach(f => f()); };
}

/* ---------------- view: settings ---------------- */
function viewSettings(view) {
  const lib = S.getLibrary(); const prefs = S.getPrefs(); const anyStems = (lib.songs || []).some(x => x.stems?.length);
  const files = Object.entries(lib.files || {});
  const idx = S.getFileIndex();
  const total = files.reduce((n, [, f]) => n + (f.size || 0), 0);
  const have = files.filter(([p, f]) => idx[p] === f.hash).reduce((n, [, f]) => n + (f.size || 0), 0);
  const ls = S.lastSync();
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  view.innerHTML = `
    <header class="bar"><div class="bar-title"><h1>Cài đặt</h1><small>${esc(lib.band || 'BandRoom')}</small></div></header>
    <div class="content settings">
      ${!standalone ? `<div class="card install"><b>Cài app lên màn hình chính</b><p>${isIOS ? 'Safari → nút Chia sẻ <span class="kbd">⎋</span> → <b>Thêm vào MH chính</b>.' : 'Menu trình duyệt ⋮ → <b>Cài đặt ứng dụng / Thêm vào màn hình chính</b>.'} Sau khi cài, app mở toàn màn hình và dùng offline ổn định hơn.</p></div>` : ''}
      <div class="card">
        <div class="set-row"><div><b>Đồng bộ</b><small>${ls ? 'Lần cuối: ' + new Date(ls).toLocaleString('vi-VN') : 'Chưa đồng bộ'}${lib.version ? ' · bản ' + esc(String(lib.version).slice(0, 16).replace('T', ' ')) : ''}</small></div>
          <button class="btn primary" data-act="sync">${ICON.sync} Đồng bộ</button></div>
        <div class="meter"><i style="width:${total ? Math.round(have / total * 100) : 0}%"></i></div>
        <small class="muted">Đã tải offline ${fmtBytes(have)} / ${fmtBytes(total)} · <span id="quota"></span></small>
        <small class="muted" id="detst"></small>
      </div>
      <div class="card">
        <label class="set-row"><div><b>Phần tôi chơi</b><small>Leader thấy bạn chơi gì khi vào buổi diễn</small></div>
          <select id="role">${ROLES.map(([v, l]) => `<option value="${v}" ${prefs.role === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        ${anyStems ? `        <label class="set-row"><div><b>Tải backing track về máy</b><small>Tắt nếu máy ít dung lượng — chỉ tải sheet</small></div><input type="checkbox" class="sw" id="dlstems" ${prefs.downloadStems ? 'checked' : ''}></label>` : ''}
        <label class="set-row"><div><b>Ngôn ngữ · Language</b><small>Tiếng Việt giữ nguyên thuật ngữ tiếng Anh (Key, Count-in, Click…)</small></div><select class="txt" id="lang" data-noi18n>${Object.entries(LANGS).map(([v, l]) => `<option value="${v}" ${getLang() === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="set-row"><div><b>Giao diện</b><small>Sáng dễ nhìn ban ngày · Tối đỡ chói khi diễn</small></div><select class="txt" id="theme">${[['light', 'Sáng'], ['dark', 'Tối (sân khấu)'], ['auto', 'Theo máy']].map(([v, l]) => `<option value="${v}" ${(localStorage.getItem('br.theme') || 'light') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="set-row"><div><b>Sheet đen tuyền</b><small>Nền đen hoàn toàn cho hợp âm và sheet khi diễn</small></div><input type="checkbox" class="sw" id="dark" ${prefs.darkSheet ? 'checked' : ''}></label>
        <label class="set-row"><div><b>Nháy theo nhịp</b><small>Chấm tròn nhấp nháy theo phách</small></div><input type="checkbox" class="sw" id="flash" ${prefs.flash ? 'checked' : ''}></label>
        ${anyStems ? `        <label class="set-row"><div><b>Tiết kiệm RAM</b><small>Dùng cho máy yếu/cũ nếu app bị tải lại khi phát stems</small></div><input type="checkbox" class="sw" id="lowmem" ${prefs.lowMem ? 'checked' : ''}></label>` : ''}
      </div>
      ${C.cloudCfg() ? `<div class="card" id="cloudcard"><b>Soạn bài cùng band</b>
        <p class="muted" style="margin:6px 0 10px">Có mã mời của Admin thì bạn tạo bài, sửa thông tin và hợp âm ngay trên điện thoại. Bài gửi về Admin duyệt rồi mới tới cả band.</p>
        <label class="set-row"><div><b>Tên của bạn</b></div><input class="txt" id="cl-name" value="${esc(C.myName())}" placeholder="VD: Minh bass"></label>
        <label class="set-row"><div><b>Mã mời</b><small>${C.myCode() ? 'Đã có mã — bạn soạn bài được' : 'Admin gửi cho bạn'}</small></div><input class="txt" id="cl-code" value="${esc(C.myCode())}" placeholder="Mã mời" autocomplete="off" autocapitalize="off"></label>
        <button class="btn primary wide" id="cl-save">Lưu</button></div>` : ''}
      <div class="card">
        <div class="set-row"><div><b>Xoá dữ liệu offline</b><small>Giải phóng bộ nhớ; lần sau online sẽ tải lại</small></div><button class="btn danger" data-act="clear">Xoá</button></div>
      </div>
      <p class="muted center">BandRoom · offline-first PWA</p>
    </div>`;
  bindCommon(view);
  $('#cl-save', view)?.addEventListener('click', async (e) => {
    const code = $('#cl-code', view).value.trim(), name = $('#cl-name', view).value.trim();
    if (!name) { toast('Nhập tên của bạn'); return; }
    if (!code) { C.setIdentity('', name); toast('Đã xoá mã mời'); route(); return; }
    e.target.disabled = true; e.target.textContent = 'Đang kiểm tra mã…';
    try { await C.checkCode(code); C.setIdentity(code, name); toast('Xong — vào tab Bài hát → ＋ Tạo bài'); route(); }
    catch (err) { toast(navigator.onLine ? 'Mã không đúng' : 'Cần có mạng để kiểm tra mã'); e.target.disabled = false; e.target.textContent = 'Lưu'; }
  });
  S.storageInfo().then(e => { const q = $('#quota', view); if (q && e) q.textContent = `bộ nhớ trình duyệt dùng ${fmtBytes(e.usage)}`; });
  S.detailStats().then(d => { const el = $('#detst', view); if (el && d.total) el.textContent = `Hợp âm & lời có sẵn offline: ${d.ok}/${d.total} bài`; });
  $('#role', view).onchange = (e) => S.setPrefs({ role: e.target.value });
  const dls = $('#dlstems', view); if (dls) dls.onchange = (e) => { S.setPrefs({ downloadStems: e.target.checked }); if (navigator.onLine) runSync(); };
  $('#dark', view).onchange = (e) => S.setPrefs({ darkSheet: e.target.checked });
  $('#lang', view).onchange = (e) => setLang(e.target.value);
  $('#theme', view).onchange = (e) => { localStorage.setItem('br.theme', e.target.value); applyTheme(); };
  $('#flash', view).onchange = (e) => S.setPrefs({ flash: e.target.checked });
  const lm = $('#lowmem', view); if (lm) lm.onchange = (e) => { S.setPrefs({ lowMem: e.target.checked }); toast('Áp dụng sau khi mở lại app'); };
  $('[data-act="clear"]', view).onclick = async () => { if (confirm('Xoá toàn bộ sheet & backing track đã tải?')) { await S.clearOffline(); toast('Đã xoá'); route(); } };
}

/* ---------------- sync UI ---------------- */
function runSync() {
  if (!navigator.onLine) { toast('Đang offline — dùng dữ liệu đã tải'); return; }
  S.sync();
}
S.bus.addEventListener('sync', (e) => {
  const d = e.detail; const bar = $('#syncbar');
  $$('.sync-btn').forEach(b => b.classList.toggle('spin', d.phase === 'start' || d.phase === 'files'));
  if (d.phase === 'files') {
    bar.classList.add('show');
    $('i', bar).style.width = (d.total ? d.done / d.total * 100 : d.files ? d.doneFiles / d.files * 100 : 100) + '%';
    $('span', bar).textContent = d.files ? `Đang tải ${d.doneFiles}/${d.files} file · ${fmtBytes(d.done)} / ${fmtBytes(d.total)}` : '';
  }
  if (d.phase === 'index' && d.changed && (['setlists', 'songs', 'settings', undefined, ''].includes(document.body.dataset.view) || (document.body.dataset.view === 'sync' && !L.isActive()))) route(); // new library: lists show it before the downloads finish
  if (d.phase === 'done') {
    bar.classList.remove('show');
    if (d.downloaded || d.changed) toast(d.failed ? `Đồng bộ xong, ${d.failed} file lỗi` : 'Đã cập nhật ✓');
    // re-render list views (not song/live, to avoid interrupting playback)
    if (!['song', 'live', 'metronome'].includes(document.body.dataset.view) || $('#view')?.dataset.missing) route(); // also retry a song page that opened before its song had synced
  }
  if (d.phase === 'error') { bar.classList.remove('show'); toast(d.error); }
});

function updateNetBadge() { document.body.classList.toggle('offline', !navigator.onLine); }
window.addEventListener('online', () => { updateNetBadge(); S.sync({ silent: true }); });
window.addEventListener('offline', updateNetBadge);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (document.body.dataset.view === 'live' || L.isActive()) keepAwake(true);
    if (navigator.onLine && Date.now() - S.lastSync() > 10 * 60e3) S.sync({ silent: true });
  }
});

/* ---------------- Live Sync ---------------- */
let songCtl = null;
const liveCleanups = [];
function applyLiveToPlayer(p) {
  if (!L.isActive()) return;
  if (L.live.state.role === 'leader') {
    p.freeRun = true; p.setOutput(true);
    // Count track present → it carries count-in + click. Otherwise, with routing, the app click goes to the in-ear outputs.
    const hasCount = p.stems.some(s => s.name === 'count' && s.buffer);
    p.clickOn = routingOn() && !hasCount;
    p.silentCountIn = !routingOn(); // count-in (e.g. starting from a chosen bar) only to the in-ear outputs, never FOH
  }
  else {
    p.setOutput(L.live.state.sound);
    const role = S.getPrefs().role; const minus = localStorage.getItem('br.live.minus') === '1';
    if (role) { const key = role.replace(/s$/, ''); for (const s of p.stems) if (s.name.toLowerCase().startsWith(key)) s.mute = minus; p.applyGains(); }
  }
}
function leaderToggle(song, nav) {
  const p = player && playerSongId === song.id ? player : null;
  if (p?.playing) { L.command('stop', { songId: song.id, pos: p.currentPos() }); return; }
  if (!p && songCtl?.mm?.running) { L.command('stop', { songId: song.id, pos: (+song.offset || 0) + songCtl.mm.now() }); return; }
  const tl = buildTimeline(song); const pr = prerollDur(song, tl); const off = +song.offset || 0;
  const cue = songCtl?.songId === song.id ? songCtl.cuePos() : null;
  // song with recorded pre-roll: start at the top of the file, no extra count-in (the Count track already counts)
  const pos = p ? p.pos : (cue ?? off + (pr ? -pr : (tl.pickup ? tl.pickup.t : 0)));
  const fromTop = pr ? pos <= 0.001 : pos <= off + (tl.pickup ? tl.pickup.t : 0) + 0.001;
  if (fromTop && nav && getCi(nav.sl.id, nav.i, song.id)) { startFromTop(song, nav.sl.id, nav.i, L.leadMs(1500), !!S.getPrefs().chain); return; }
  const prefCi = S.getPrefs().countInBars || 0;
  const ci = pr && pos <= 0.001 ? 0 : fromTop ? prefCi : Math.max(1, prefCi); // from a chosen bar: always count the band in
  const b0 = barAt(tl, Math.max(0, pos - (+song.offset || 0)));
  const ciDur = tl.noTempo ? 0 : ci * b0.full * b0.beatDur;
  L.command('play', { songId: song.id, sl: nav?.sl.id, i: nav?.i, pos, countIn: ci, at: L.serverNow() + L.leadMs(1500) + ciDur * 1000, chain: !!(nav && S.getPrefs().chain) });
}
/* ---------- count-in per setlist (not per song): N bars at a chosen tempo/meter before a song ----------
   Kept on the leader's device (localStorage) and sent inside the Live commands, so members need nothing.
   The app plays the click; the song's backing still starts exactly at its bar 1 right after. */
const ciKey = (slId) => 'br.ci.' + slId;
function ciMap(slId) { try { return JSON.parse(localStorage.getItem(ciKey(slId))) || {}; } catch { return {}; } }
function getCi(slId, i, songId) { const c = slId != null ? ciMap(slId)[i] : null; return c && c.songId === songId && +c.bars > 0 ? c : null; }
function setCi(slId, i, songId, c) { const m = ciMap(slId); if (c && +c.bars > 0) m[i] = { songId, bars: +c.bars, bpm: +c.bpm || 0, ts: c.ts || '' }; else delete m[i]; localStorage.setItem(ciKey(slId), JSON.stringify(m)); }
const ciSeg = (c) => ({ type: 'break', label: 'Đếm vào', bars: +c.bars, ...(+c.bpm ? { bpm: +c.bpm } : {}), ...(c.ts ? { timeSig: c.ts } : {}), click: true, ci: true });
const ciDurMs = (c, song) => c ? buildTimeline(breakSong(ciSeg(c), song)).end * 1000 : 0;
// start a song from its top: setlist count-in (if any) → song; backing bar 1 lands right after the count-in
function startFromTop(song, slId, i, leadMs, chain) {
  const tl = buildTimeline(song); const pr = prerollDur(song, tl); const off = +song.offset || 0;
  const c = getCi(slId, i, song.id); const T0 = L.serverNow() + leadMs;
  if (c) {
    L.command('break', { sl: slId, at: T0, seg: ciSeg(c), nextId: song.id });
    const bar1 = T0 + ciDurMs(c, song); const pk = !pr && tl.pickup ? tl.pickup.t : 0; // a pickup sits inside the last count-in bar
    L.command('play', { songId: song.id, sl: slId, i, pos: pr ? 0 : off + pk, countIn: 0, at: bar1 + pk * 1000, chain });
    return;
  }
  const pos = off + (pr ? -pr : (tl.pickup ? tl.pickup.t : 0));
  const ci = pr ? 0 : (S.getPrefs().countInBars || 0);
  const b0 = barAt(tl, Math.max(0, pos - off)); const ciDur = tl.noTempo ? 0 : ci * b0.full * b0.beatDur;
  L.command('play', { songId: song.id, sl: slId, i, pos, countIn: ci, at: T0 + ciDur * 1000, chain });
}
// ▶ Bắt đầu buổi diễn / ▶ từ bài này: whole band jumps to the song and starts together, setlist chains to the end
function leaderStart(slId, i) {
  const sl = S.setlistById(slId); const it = sl && songItems(sl)[i]; const song = it && S.songById(it.songId); if (!song) return;
  if ((player?.playing || songCtl?.mm?.running) && !confirm(`Band đang diễn. Dừng và bắt đầu lại từ "${song.title}"?`)) return;
  S.setPrefs({ chain: true }); unlockAudio();
  startFromTop(song, slId, i, L.leadMs(2500), true);
}
function leaderLoad(slId, i) {
  const sl = S.setlistById(slId); const it = sl && songItems(sl)[i]; if (!it) return;
  L.command('load', { songId: it.songId, sl: slId, i });
}
function renderLiveBar(el, song, nav) {
  if (!el) return;
  const st = L.live.state; const leader = st.role === 'leader';
  const members = st.members.filter(m => m.role === 'member');
  const ready = members.filter(m => m.status?.song === song.id && m.status?.ready).length;
  const nx = nav?.next?.song; const brk = nav?.brk;
  const nextTxt = nx ? `Tiếp: <b>${esc(nx.title)}</b>${nx.bpm ? ' · ' + nx.bpm + ' BPM' : ''}${nx.key ? ' · ' + esc(nx.key) : ''}${brk ? (+brk.bars > 0 ? ` · nghỉ ${+brk.bars} ô trước` : ' · <i>nghỉ tự do trước</i>') : ''}` : (nav ? '<b>Bài cuối</b> của setlist' : '');
  el.className = 'livebar dock' + (leader ? ' leader' : '');
  el.innerHTML = `<div class="lb-info">
      <div class="lb-r1"><span class="lb-st" id="lbst">–</span><b class="lb-no">${nav ? `Bài ${nav.i + 1}/${nav.count}` : esc(song.title)}</b><span class="lb-pos" id="lbpos"></span></div>
      <div class="lb-prog"><i id="lbprog"></i></div>
      <div class="lb-r2"><span class="lb-next">${nextTxt}</span><span class="lb-meta"><span class="ldot ${st.connected ? 'on' : ''}"></span>${leader ? `${ready}/${members.length} sẵn sàng` : st.connected ? (st.members.some(m => m.role === 'leader') ? '🔒 theo Leader' : 'Leader mất kết nối…') : 'Mất kết nối…'}</span></div>
    </div>
    <div class="lb-ctl">${leader ? `
      <button data-lv="list" aria-label="Danh sách buổi diễn" title="Danh sách bài">${ICON.list}</button>
      <button data-lv="prev" ${nav?.prev ? '' : 'disabled'} aria-label="Bài trước" title="Bài trước (←)">${ICON.prev}</button>
      <button class="lvplay" id="lbplay" data-act="toggle" title="Phát / dừng cả band (Space)">${ICON.play}</button>
      <button data-lv="next" ${nav?.next ? '' : 'disabled'} aria-label="Bài sau" title="Bài sau (→)">${ICON.next}</button>`
    : `<button data-lv="sound" class="${st.sound ? 'on' : ''}">${st.sound ? (song.stems?.length ? '🔊 Tiếng' : '🔊 Click') : '🔇 Chỉ xem'}</button>`}</div>`;
}
// per-frame: state chip (ĐANG DIỄN / ĐẾM VÀO / SẴN SÀNG / DỪNG), section + bar, progress, play icon
function updateDock(sctx, t, running, target) {
  const stEl = document.getElementById('lbst'); if (!stEl) return;
  const tl = sctx.mm.tl; const leader = L.live.state.role === 'leader';
  const counting = running && t != null && t < target - 0.02;
  const state = counting ? ['ĐẾM VÀO', 'ci'] : running ? ['ĐANG DIỄN', 'on'] : sctx.cueT != null ? ['SẴN SÀNG', 'rdy'] : [leader ? 'ĐANG DỪNG' : 'CHỜ LEADER', ''];
  const tt = t ?? sctx.cueT;
  let pos = '';
  if (tt != null && !tl.noTempo) {
    const first = tl.pickup ? tl.pickup.t : 0;
    if (tt < first - 0.02) pos = counting && target > 0.01 ? 'vào ô ' + barAt(tl, target + 1e-4).n : 'trước intro';
    else { const b = barAt(tl, tt + 1e-4); const sec = tl.sections.find(x => tt >= x.t - 1e-6 && tt < x.t + x.dur - 1e-6); pos = b.pickup ? 'ô lấy đà' : tt >= tl.end ? 'hết bài' : `${sec?.name ? sec.name + ' · ' : ''}ô ${b.n}`; }
  }
  const key = state.join() + '|' + pos;
  if (stEl.dataset.k !== key) { stEl.dataset.k = key; stEl.textContent = state[0]; stEl.className = 'lb-st ' + state[1]; const pe = document.getElementById('lbpos'); if (pe) pe.textContent = pos; }
  const pr = document.getElementById('lbprog');
  if (pr && !tl.noTempo && tl.end > 0) { const a = tl.pickup ? tl.pickup.t : 0; const f = tt == null ? 0 : Math.max(0, Math.min(1, (tt - a) / (tl.end - a))); const w = f.toFixed(3); if (pr.dataset.w !== w) { pr.dataset.w = w; pr.style.transform = `scaleX(${w})`; } }
  if (leader) { const pb = document.getElementById('lbplay'); const want = running ? 'p' : 'r'; if (pb && pb.dataset.s !== want) { pb.dataset.s = want; pb.innerHTML = running ? ICON.pause : ICON.play; } }
}
async function waitCtl(songId, ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (songCtl?.songId === songId) return songCtl; await new Promise(r => setTimeout(r, 50)); }
  return null;
}
function goSong(m) {
  if (document.body.dataset.view === 'song' && songCtl?.songId === m.songId) return;
  location.hash = `#/song/${encodeURIComponent(m.songId)}` + (m.sl != null ? `?sl=${encodeURIComponent(m.sl)}&i=${m.i}` : '');
}
/* ---------------- Setlist chain: song → break (N bars) → next song, sample-accurate ----------------
 Commands (same shape locally and over Live Sync):
   play  {songId, sl, i, pos, at, countIn, chain}  — `at` = clock time (ms) when audio position `pos` is heard
   break {sl, item, at}                              — break item starts at `at`
   stop / load
 Locally the clock is performance.now(); in Live Sync it is the Leader's clock (L.serverNow()). */
const chain = { timers: [], keep: [], breakMm: null, raf: 0 };
const chainOwner = () => !L.isActive() || L.isPrimary(); // a second leader tab/device does not chain (the primary does)
function chainClear() {
  chain.timers.forEach(clearTimeout); chain.timers = [];
  chain.breakMm?.stop(); chain.breakMm = null; hideBreak();
  chain.keep.forEach(x => { try { x.dispose ? x.dispose() : x.stop(); } catch {} }); chain.keep = [];
  if (nextUp && nextUp.p !== player && nextUp.p.playing) nextUp.p.pause();
}
function dispatch(m) {
  if (L.isActive() && L.live.state.role === 'leader') L.command(m.cmd, m);
  else handleCmd({ ...m, t: 'cmd' });
}
const later = (fn, ms) => chain.timers.push(setTimeout(fn, Math.max(0, ms)));
function slIndex(slId, i) { // item index of the i-th song of a setlist
  const sl = S.setlistById(slId); if (!sl) return null;
  let n = -1; const idx = sl.items.findIndex(it => (!it.type || it.type === 'song') && ++n === i);
  return idx < 0 ? null : { sl, idx };
}
function planChain(song, m) {
  const loc = m.sl != null ? slIndex(m.sl, m.i) : null; if (!loc) return;
  const tl = buildTimeline(song); const off = +song.offset || 0;
  const endT = tl.bars.length ? tl.end : (song.duration || 0) - off;
  if (!(endT > 0)) return;
  const endAt = m.at + (off + endT - (m.pos || 0)) * 1000;
  if (songCtl?.songId === song.id && songCtl.mm) songCtl.mm.endT = endT;
  if (player && playerSongId === song.id) player.clickEndPos = off + endT; // no click past the song's last bar
  const items = loc.sl.items; let k = loc.idx + 1;
  const brk = items[k]?.type === 'break' ? items[k] : null;
  const brkIdx = k; if (brk) k++;
  let nextI = m.i; const nextIt = items.slice(k).find(it => !it.type || it.type === 'song');
  if (nextIt) nextI = items.slice(0, items.indexOf(nextIt) + 1).filter(it => !it.type || it.type === 'song').length - 1;
  const nextSong = nextIt && S.songById(nextIt.songId);
  let down = endAt;
  const sendAt = endAt - 3500 - L.serverNow();
  if (brk && +brk.bars > 0) { down += buildTimeline(breakSong(brk, nextSong)).end * 1000; later(() => dispatch({ cmd: 'break', sl: m.sl, item: brkIdx, at: endAt }), sendAt); }
  if (!nextSong) { later(() => { if (!hasAudio(song) && songCtl?.songId === song.id) songCtl.stopMetronome?.(); if (!L.isActive()) toast('Hết setlist 🎉'); }, endAt - L.serverNow() + 300); return; }
  if (brk && !(+brk.bars > 0)) { // free break ("Nghỉ 15 phút"): stop after this song, open the next one and wait for the leader
    const fileEnd = player && playerSongId === song.id && player.duration ? m.at + (player.duration - (m.pos || 0)) * 1000 : endAt;
    later(() => { if (!hasAudio(song) && songCtl?.songId === song.id) songCtl.stopMetronome?.(); }, endAt - L.serverNow() + 300);
    later(() => dispatch({ cmd: 'load', songId: nextSong.id, sl: m.sl, i: nextI }), Math.max(endAt, fileEnd) - L.serverNow() + 600); // after the backing's tail has rung out
    return;
  }
  const ntl = buildTimeline(nextSong); const npr = prerollDur(nextSong, ntl);
  const nci = chainOwner() ? getCi(m.sl, nextI, nextSong.id) : null;
  if (nci) { const at0 = down; later(() => dispatch({ cmd: 'break', sl: m.sl, at: at0, seg: ciSeg(nci), nextId: nextSong.id }), sendAt); down += ciDurMs(nci, nextSong); }
  if (!npr && !(brk && +brk.bars > 0) && !nci && ntl.pickup) down += -ntl.pickup.t * 1000; // pickup after the previous song ends
  // pre-roll (N bars of click/count recorded before the intro): the file starts right after the break, bar 1 follows N bars later
  const at = down - ((+nextSong.offset || 0) - npr) * 1000;
  // link: devices playing audio derive the next start from this song's own audio clock → no gap, no overlap, sample-accurate
  const link = { songId: song.id, endPos: off + endT, off, delta: (at - endAt) / 1000 };
  if (hasAudio(nextSong)) later(() => prepPlayer(nextSong), 1500); // decode + build the next player while this song plays
  later(() => dispatch({ cmd: 'play', songId: nextSong.id, sl: m.sl, i: nextI, pos: 0, at, showAt: endAt, countIn: 0, chain: true, link, gap: !!(nci || (brk && +brk.bars > 0)) }), sendAt + 50);
}
let nextUp = null; // { songId, p } — next song's player, prepared off-page
function prepPlayer(song) {
  if (nextUp?.songId === song.id) return nextUp.p;
  if (nextUp && nextUp.p !== player) { try { nextUp.p.dispose(); } catch {} }
  const p = makePlayer(song); nextUp = { songId: song.id, p }; return p;
}
// ctx time of the next song's start, from the previous song's audio timeline (leader / local playback)
function linkCtx(m) {
  const k = m.link; if (!k) return null;
  const old = player;
  if (old && playerSongId === k.songId && old.playing && old.freeRun !== false && !old.isCountingIn()) return old.startCtx + (k.endPos - old.startPos) / (old.rate || 1) + k.delta;
  const mm = songCtl?.songId === k.songId ? songCtl.mm : null;
  if (mm?.running && mm.scale === 1) return mm.ctxOf(k.endPos - k.off) + k.delta;
  return null;
}
function countInMs(song, m) {
  if (!m.countIn) return 0; const tl = buildTimeline(song); if (tl.noTempo) return 0;
  const b = barAt(tl, Math.max(0, (m.pos || 0) - (+song.offset || 0))); return m.countIn * b.full * b.beatDur * 1000;
}
function startAudio(p, m, ctxAt) {
  if (L.isActive() && L.live.state.role !== 'leader') { L.startSynced(p, m); return; } // members with practice stems: drift-corrected
  L.stopDrift(); p.playAt(ctxAt ?? L.ctxTimeForServer(m.at), m.pos || 0, m.countIn || 0); // leader / local: free-running reference
}
function retire(old, nextSong, ctxAt, gap) {
  chain.keep.push(old);
  // next song starts with its own pre-roll → let this song's tail ring out; otherwise a short fade where they meet
  if (!prerollDur(nextSong) && !gap) old.fadeOutAt((ctxAt ?? old.ctx.currentTime) - 0.05);
  const tail = Math.max(0, old.duration - old.currentPos());
  setTimeout(() => { try { old.dispose(); } catch {} chain.keep = chain.keep.filter(x => x !== old); }, (tail + 1.5) * 1000);
}
const snapCue = (song, pos) => { // stop/cue position → start of its bar
  if (pos == null || !song) return pos; const tl = buildTimeline(song); const off = +song.offset || 0; const t = pos - off;
  if (pos <= 0.001 || tl.noTempo) return 0;
  if (t < (tl.pickup ? tl.pickup.t : 0) - 1e-3) return 0; // stopped inside the pre-roll / intro silence → back to the top of the file
  if (t <= (tl.pickup ? tl.pickup.t : 0) + 1e-3) return pos;
  return off + barAt(tl, t).t;
};
function haltAll() { chainClear(); L.stopDrift(); if (nextUp?.p.playing) nextUp.p.pause(); if (player?.playing) player.pause(); songCtl?.stopMetronome?.(); }
async function handleCmd(m) {
  if (m.cmd === 'end') { haltAll(); if (L.live.state.role !== 'leader') { L.stopDrift(); L.disconnect(); toast('Leader đã kết thúc buổi diễn'); } return; }
  if (m.cmd === 'play' || m.cmd === 'break') { for (let k = 0; k < 40 && !L.clockReady(); k++) await new Promise(r => setTimeout(r, 75)); }
  if (m.cmd === 'stop') {
    haltAll();
    const cue = snapCue(S.songById(m.songId), m.pos);
    if (player && cue != null && playerSongId === m.songId) player.seek(cue);
    if (songCtl?.songId === m.songId) songCtl.setCue(cue > 0.001 ? cue : null);
    return;
  }
  if (m.cmd === 'break') { scheduleBreak(m); return; }
  let song = S.songById(m.songId);
  if (!song && m.songId) { // just joined: the library may still be syncing
    for (let k = 0; k < 40 && !song; k++) { await new Promise(r => setTimeout(r, 150)); song = S.songById(m.songId); }
  }
  if (song && !S.hasDetail(m.songId)) song = await S.ensureSong(m.songId); // chart/tempo map from the phone's store
  if (!song) { toast('Bài chưa có trên máy — hãy đồng bộ'); return; }
  if (m.cmd === 'load') { haltAll(); goSong(m); return; }
  if (m.cmd === 'cue') { // leader stopped and picked a bar: everyone gets ready there
    haltAll();
    if (songCtl?.songId !== m.songId || document.body.dataset.view !== 'song') { goSong(m); await waitCtl(m.songId); }
    if (hasAudio(song) && songCtl?.songId === m.songId) await songCtl.ensurePlayer();
    if (player && playerSongId === m.songId) player.seek(m.pos);
    songCtl?.setCue(m.pos);
    return;
  }
  if (m.cmd === 'play') { preloadSong(song); startSongAt(m, song); }
}
let nowPlaying = null; // last play command (for the Live page's "now playing" link)
async function startSongAt(m, song) {
  nowPlaying = m;
  const same = songCtl?.songId === m.songId && document.body.dataset.view === 'song';
  if (same) { // resume / start from a chosen bar on the page already open
    if (hasAudio(song)) {
      await songCtl.ensurePlayer();
      if (player && playerSongId === m.songId && player.duration) { applyLiveToPlayer(player); startAudio(player, m); }
    } else songCtl.startMetronomeAt?.(m);
    afterStart(song, m); return;
  }
  // another song (setlist chain or leader's choice): prepare its audio first, swap the page right at the boundary
  let p = null;
  if (hasAudio(song)) { p = prepPlayer(song); await p._loading; if (!p.duration) { p = null; } }
  const ctxAt = p ? linkCtx(m) : null; // while the previous song is still the current player
  if (p) { const prevEnd = player && m.link && playerSongId === m.link.songId ? player.startCtx + (m.link.endPos - player.startPos) : null; startAudio(p, m, ctxAt); window.__br.lastLink = { prevEnd, ctxAt, start: p.startCtx, startPos: p.startPos }; }
  const switchAt = m.showAt != null ? m.showAt - countInMs(song, m) - 120 : L.serverNow();
  later(async () => {
    const old = player;
    if (old && old !== p) { player = null; playerSongId = null; retire(old, song, ctxAt, m.gap); }
    if (songCtl && songCtl.songId !== m.songId && songCtl.mm?.running) { const mm = songCtl.mm; mm.keepAlive = true; chain.keep.push(mm); setTimeout(() => mm.stop(), Math.max(0, (m.showAt ?? m.at) - L.serverNow()) + 300); }
    if (p) { player = p; playerSongId = song.id; if (nextUp?.p === p) nextUp = null; }
    goSong(m);
    const ctl = await waitCtl(m.songId); if (!ctl) return;
    if (!p) ctl.startMetronomeAt?.(m);
    afterStart(song, m);
  }, switchAt - L.serverNow());
}
function afterStart(song, m) {
  if (m.chain && chainOwner()) planChain(song, m);
  // decode the next song of the setlist while this one plays (large WAVs take a moment)
  if (m.sl != null && tracksMode(song)) setTimeout(() => { const sl = S.setlistById(m.sl); const nx = sl && songItems(sl)[(m.i ?? -1) + 1]; preloadSong(nx && S.songById(nx.songId)); }, 2500);
}
L.live.addEventListener('cmd', (e) => handleCmd(e.detail));
// this leader tab/device just became the primary one (the other left): take over chaining the setlist
L.live.addEventListener('primary', (e) => {
  const m = nowPlaying; if (!e.detail || !m?.chain) return;
  const song = S.songById(m.songId);
  const running = (player?.playing && playerSongId === m.songId) || (songCtl?.songId === m.songId && songCtl.mm?.running);
  if (song && running) planChain(song, m); // already-sent commands are dropped as duplicates by the server
});
window.__br = { player: () => player, songCtl: () => songCtl, awake: () => [wantAwake, !!wakeLock, !!noSleep?.isEnabled], brk: () => chain.breakMm }; // debug / tests

/* ---------- break overlay ---------- */
function hideBreak() { cancelAnimationFrame(chain.raf); $('#breakov')?.remove(); }
function scheduleBreak(m) {
  const sl = S.setlistById(m.sl); const item = m.seg || sl?.items[m.item]; if (!item) return;
  const nextIt = m.nextId ? { songId: m.nextId } : sl?.items.slice(m.item + 1).find(it => !it.type || it.type === 'song');
  const next = nextIt && S.songById(nextIt.songId);
  const bs = breakSong(item, next); const tl = buildTimeline(bs);
  const mm = new GridMetronome(bs); mm.endT = tl.end;
  mm.silent = item.click === false || (L.isActive() && L.live.state.role === 'leader' && !routingOn()); // FOH gets no click; routed → in-ear outputs
  later(() => {
    chain.breakMm?.stop(); chain.breakMm = mm;
    mm.start(0, L.ctxTimeForServer(m.at));
    if (item.voice !== false) speakBreak(getCtx(), mm.out, tl, (t) => mm.ctxOf(t), { next }).catch(() => {}); // spoken "1 . 2 . 1 2 3 4" into the next song, same in-ear route as the click
    showBreak(item, next, mm, tl);
  }, m.at - L.serverNow() - 400);
}
function showBreak(item, next, mm, tl) {
  hideBreak();
  const nm = next ? tempoMarkers(next) : [];
  const el = document.createElement('div'); el.id = 'breakov';
  el.innerHTML = `<div class="bk-top"><span class="bk-tag ${item.ci ? 'ci' : ''}">${item.ci ? 'ĐẾM VÀO' : 'ĐOẠN NGHỈ'}</span><b>${esc(item.ci ? `${item.bars} ô · ${item.bpm || next?.bpm || ''} BPM` : item.label || 'Nghỉ')}</b><button class="bk-min" aria-label="Thu nhỏ">▾</button></div>
    <div class="bk-main"><div class="bk-bar"><span id="bkbar">–</span><small>/ ${tl.totalBars} ô</small></div><div class="bk-dots" id="bkdots"></div><div class="bk-left" id="bkleft"></div></div>
    ${next ? `<div class="bk-next"><small>Tiếp theo</small><b>${esc(next.title)}</b><span>${nm.map(x => `${x.bpm} BPM ${x.timeSig}`).filter((v, i, a) => a.indexOf(v) === i).slice(0, 3).join(' → ')}${next.key ? ' · Key ' + esc(next.key) : ''}</span></div>` : ''}`;
  document.body.appendChild(el);
  el.querySelector('.bk-min').onclick = () => el.classList.toggle('mini');
  const frame = () => {
    chain.raf = requestAnimationFrame(frame);
    const t = mm.now();
    if (t >= tl.end - 0.02) { hideBreak(); return; }
    if (t < 0) { $('#bkleft').textContent = 'Bắt đầu sau ' + Math.ceil(-t) + 's'; return; }
    const b = barAt(tl, t);
    $('#bkbar').textContent = b.n;
    $('#bkleft').textContent = `còn ${Math.max(0, Math.ceil(tl.end - t))} giây · ${b.full}/${b.unit} · ${b.bpm} BPM`;
    for (const x of mm.popBeats()) $('#bkdots').innerHTML = Array.from({ length: x.beats }, (_, i) => `<i class="${i === x.beat ? (i ? 'on' : 'on a') : ''}"></i>`).join('');
  };
  chain.raf = requestAnimationFrame(frame);
}

setInterval(() => {
  const st = L.live.state; if (!st.connected) return;
  const sg = songCtl && S.songById(songCtl.songId);
  L.sendStatus({ song: songCtl?.songId || null, ready: !!sg && (!hasAudio(sg) || !!(player && player.duration && playerSongId === songCtl.songId)), err: L.live.track ? Math.round(L.live.track.err * 1000) : null, rtt: st.rtt != null ? Math.round(st.rtt) : null, sound: st.sound, lat: st.manualMs });
}, 1500);
/* ---------- member in a live show: follow-only ----------
   Nothing on a member's phone may move playback away from the leader: no seeking by tapping bars,
   no start/stop/tempo, no navigating to another song. Personal things stay: zoom, dark sheet, notes, sound on/off, click subdivision. */
let liveSig = '';
const memberLocked = () => L.isActive() && L.live.state.role === 'member';
const LOCK_SEL = '#sheet, [data-mm="go"], [data-mm="-"], [data-mm="+"], [data-mm="tap"], [data-act="toggle"], [data-act="start"], [data-act="rew"], [data-act="fwd"], [data-act="loop"], [data-mk], [data-act="chain"], .songnav a, [data-act="back"], .wave-wrap, .mini-bar, #tabbar a:not([href="#/sync"]), [data-load], .row[href]';
let lockToastT = 0;
const lockGuard = (e) => {
  if (!memberLocked()) return;
  const t = e.target.closest?.(LOCK_SEL); if (!t) return;
  if (document.body.dataset.view === 'sync' && !t.closest('#tabbar')) return; // Live page itself stays usable (leave button…)
  if (e.target.closest('#sheet .lyr, #sheet .lyr-empty')) return; // the lyrics page is the member's own: scroll, text size — nothing follows the leader there
  if (e.type === 'pointerdown' && !t.matches('.wave-wrap, .mini-bar')) return; // keep scrolling / pinch on the sheet
  e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
  if (e.type === 'click' && Date.now() - lockToastT > 1500) { lockToastT = Date.now(); toast('🔒 Đang theo Leader — điều khiển do Leader nắm. Rời buổi diễn ở tab Live.'); }
};
['click', 'pointerdown'].forEach(ev => document.addEventListener(ev, lockGuard, true));
L.live.addEventListener('change', () => {
  document.body.classList.toggle('live-on', L.live.state.connected);
  document.body.classList.toggle('live-member', memberLocked());
  keepAwake(document.body.dataset.view === 'live' || L.isActive());
  const st = L.live.state; const sig = [st.connected, st.role, st.mode, st.error, st.path, st.relay].join('|');
  if (sig === liveSig) return; liveSig = sig;
  if (document.body.dataset.view === 'sync') route();
});

let qrReady = null;
const loadQr = () => qrReady ||= new Promise((res) => { const s = document.createElement('script'); s.src = 'vendor/qrcode.js'; s.onload = () => res(window.qrcode); s.onerror = () => res(null); document.head.appendChild(s); });

function viewSync(view) {
  const st = L.live.state; const prefs = S.getPrefs(); const lib = S.getLibrary(); const anyStems = (lib.songs || []).some(x => x.stems?.length);
  const lanHere = L.liveAvailable();
  const code = lib.live?.code;
  const name = localStorage.getItem('br.live.name') || '';
  const minusOn = localStorage.getItem('br.live.minus') === '1';
  const role = st.role;
  const instName = esc((ROLES.find(r => r[0] === prefs.role) || ROLES[0])[1]);
  const canLead = L.isLocalHost() || localStorage.getItem('br.live.leaderDevice') === '1';
  const memberRows = () => st.members.map(m => `<div class="row"><span class="num ico" style="--c:${m.role === 'leader' ? '#2563EB' : '#22C55E'}">${esc((m.name || '?')[0])}</span>
      <div class="row-main"><b>${esc(m.name)}${m.role === 'leader' ? ' · Leader' : ''}</b><small>${esc(m.inst || '')}${m.status?.via === 'relay' ? ' · qua máy chủ' : ''}${m.status?.rtt != null && m.role !== 'leader' ? ' · ping ' + m.status.rtt + 'ms' : ''}${m.status?.err != null ? ' · lệch ' + (m.status.err > 0 ? '+' : '') + m.status.err + 'ms' : ''}${m.status?.lat ? ' · bù ' + m.status.lat + 'ms' : ''}${m.status?.sound === false ? ' · chỉ xem' : ''}</small></div>
      <div class="row-tags">${m.role === 'member' ? (m.status?.ready ? '<span class="tag ok">Sẵn sàng</span>' : '<span class="tag">Đang nạp…</span>') : ''}</div></div>`).join('') || '<div class="empty small">Chưa có ai kết nối</div>';
  const connecting = !!st.want && !st.connected;
  let body;
  if (!st.connected) {
    body = `
      ${code && !connecting ? '<div class="card showfind" id="lvfind" aria-live="polite"><span class="ldot"></span><div><b>Đang tìm buổi diễn…</b><small>App tự kiểm tra xem Leader đã mở buổi diễn chưa</small></div></div>' : ''}
      <div class="card">
        <div class="set-row" style="display:block"><b>Vào buổi diễn</b><small>${connecting ? '<b style="color:var(--hl)">Đang kết nối…</b>' : 'Leader mở buổi diễn trước, sau đó bạn bấm vào. Dùng 4G hoặc Wi-Fi có internet.'}</small></div>
        <label class="set-row"><div><b>Tên của bạn</b></div><input class="txt" id="lvname" value="${esc(name)}" placeholder="VD: Minh bass"></label>
        ${anyStems ? `        <label class="set-row"><div><b>Tự tắt phần của tôi</b><small>Nhạc cụ: ${instName} (đổi trong Cài đặt)</small></div><input type="checkbox" class="sw" id="lvminus" ${minusOn ? 'checked' : ''}></label>` : ''}
        ${L.relayCfg() ? `        <label class="set-row"><div><b>Luôn dùng relay (dữ liệu di động)</b><small>Đi qua máy chủ của band thay vì nối thẳng tới máy Leader. Bật nếu 4G/5G vào không được — app cũng tự chuyển sau vài giây.</small></div><input type="checkbox" class="sw" id="lvrelay" ${L.relayForced() ? 'checked' : ''}></label>` : ''}
        ${connecting ? `<button class="btn wide" data-sx="leave">Huỷ</button>` : `<button class="btn primary wide" data-sx="join" ${code ? '' : 'disabled'}>Vào buổi diễn</button>`}
        ${st.error ? `<p class="muted" style="color:var(--bad);margin-top:10px">${esc(st.error)}</p>` : ''}
        ${!code ? `<p class="muted" style="margin-top:10px">App chưa có mã buổi diễn — Leader mở Admin rồi Publish, sau đó đồng bộ lại app.</p>` : ''}
        <p class="muted" style="margin-top:10px">Dùng tai nghe <b>có dây</b> (Bluetooth trễ 150–300 ms).</p>
        ${lanHere ? `<button class="btn wide" data-sx="joinlan" style="margin-top:6px">Vào qua mạng nội bộ (không cần internet)</button>`
          : lib.live?.url ? `<button class="btn wide" data-sx="golan" style="margin-top:6px">Không có internet? Vào qua Wi-Fi của band</button>` : ''}
      </div>
      ${canLead ? `<div class="card"><div class="set-row" style="display:block"><b>Máy này là Leader</b><small>Phát Backing ra FOH, Count + click ra in-ear (bật định tuyến cổng ra bên dưới) và điều khiển cả band.</small></div>
        <button class="btn primary wide" data-sx="lead" ${code ? '' : 'disabled'}>Mở buổi diễn (online)</button>
        ${lanHere ? `<button class="btn wide" data-sx="leadlan" style="margin-top:6px">Mở buổi diễn qua mạng nội bộ (không cần internet)</button>` : ''}</div>` : ''}
      ${canLead && canTracks() ? '<div class="card"><b>Âm thanh ra (máy leader)</b><div id="outpanel" style="margin-top:8px"></div></div>' : ''}`;
  } else if (role === 'leader') {
    body = `
      <div class="card show-open"><div class="set-row"><div><b><span class="ldot on"></span> Buổi diễn đang mở · ${st.mode === 'lan' ? 'mạng nội bộ' : 'online'}</b><small>${st.mode === 'lan' ? 'Thành viên quét mã bên dưới (cùng Wi-Fi với Mac).' : 'Thành viên mở app → tab Live → <b>Vào buổi diễn</b>.'} · Đã vào: <span class="cnt" id="lvcount2">${st.members.filter(m => m.role === 'member').length}</span> người${st.mode !== 'lan' ? `<br>${st.relay === 'on' ? 'Dự phòng qua máy chủ: <b>sẵn sàng</b> (thành viên dùng 4G/5G vẫn vào được)' : st.relay === 'wait' ? 'Dự phòng qua máy chủ: đang kết nối…' : st.relay === 'taken' ? 'Dự phòng qua máy chủ: một Leader khác đang giữ' : st.relay === 'denied' || st.relay === 'err' ? 'Dự phòng qua máy chủ: <b style="color:var(--bad)">chưa nối được</b> — thành viên trên 4G có thể không vào được (app tự thử lại)' : 'Dự phòng qua máy chủ: chưa bật (Admin bật "Kho bài online" rồi Publish)'}` : ''}</small></div><button class="btn ghost small" data-sx="endshow">Kết thúc</button></div></div>
      <div class="card"><b>Setlist</b>
        <select id="lvsl" class="txt" aria-label="Setlist">${lib.setlists.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '')).map(sl => `<option value="${esc(sl.id)}">${esc(sl.name)} · ${esc(sl.date)}</option>`).join('')}</select>
        ${player?.playing && playerSongId ? `<a class="btn wide nowbtn" href="#/song/${encodeURIComponent(playerSongId)}${nowPlaying?.songId === playerSongId && nowPlaying.sl != null ? `?sl=${encodeURIComponent(nowPlaying.sl)}&i=${nowPlaying.i}` : ''}"><span class="ldot on"></span> Đang diễn: ${esc(S.songById(playerSongId)?.title || '')} — mở trang bài</a>` : ''}
        <button class="btn primary wide startbtn" id="lvstart">▶ Bắt đầu buổi diễn<small id="lvstartsub"></small></button>
        <div class="rows" id="lvsongs" style="margin-top:12px"></div>
        <p class="muted">Chạm tên bài: đưa cả band tới bài đó, chưa phát. ▶ bên phải: bắt đầu từ bài đó. Đang diễn: dùng thanh điều khiển ở cuối trang bài (Space = ▶/■, ← → = chuyển bài).</p></div>
      ${st.mode === 'lan' ? `<div class="card qrcard"><div class="qr" id="qr"></div><div><b>Thành viên quét mã để vào</b><div id="lanurls" class="muted"></div></div></div>` : ''}
      ${canTracks() ? '<div class="card"><b>Âm thanh ra (máy leader)</b><div id="outpanel" style="margin-top:8px"></div></div>' : ''}
      <div class="card"><b>Đang kết nối (<span id="lvcount">${st.members.length}</span>)</b><div class="rows" id="lvmem" style="margin-top:8px">${memberRows()}</div></div>`;
  } else {
    body = `
      <div class="card"><div class="set-row"><div><b>Đã vào buổi diễn</b><small>${st.mode === 'lan' ? 'mạng nội bộ' : st.path === 'relay' ? 'qua máy chủ' : 'trực tiếp'} · ping ${st.rtt != null ? Math.round(st.rtt) : '–'} ms · độ chính xác ±${st.rtt != null ? Math.max(1, Math.round(st.rtt / 2)) : '–'} ms</small></div><button class="btn danger" data-sx="leave">Rời</button></div>
        ${anyStems ? `        <label class="set-row"><div><b>Tự tắt phần của tôi</b><small>${instName}</small></div><input type="checkbox" class="sw" id="lvminus2" ${minusOn ? 'checked' : ''}></label>` : ''}
        <label class="set-row"><div><b>${anyStems ? 'Phát backing/click trên máy này' : 'Click trên máy này'}</b><small>${anyStems ? 'Tắt nếu chỉ muốn xem sheet + thanh chạy' : 'Nghe click qua tai nghe điện thoại. Tắt nếu chỉ cần xem sheet + thanh chạy'}</small></div><input type="checkbox" class="sw" id="lvsound" ${st.sound ? 'checked' : ''}></label>
        <div class="set-row" style="display:block"><div><b>Bù trễ máy này: <span id="latv">${st.manualMs > 0 ? '+' : ''}${st.manualMs}</span> ms</b><small>Nghe máy mình <b>chậm</b> hơn band → kéo sang +, <b>nhanh</b> hơn → kéo sang −</small></div>
          <input type="range" id="lvlat" min="-120" max="120" step="1" value="${st.manualMs}" style="width:100%"></div>
        <p class="muted">App tự chuyển tới bài Leader chọn. Chia click (×2 ×3 ÷2 ÷3) chỉnh ở khung metronome trên trang bài.</p></div>
      <div class="card"><b>Đang kết nối (<span id="lvcount">${st.members.length}</span>)</b><div class="rows" id="lvmem" style="margin-top:8px">${memberRows()}</div></div>`;
  }
  view.innerHTML = `<header class="bar"><div class="bar-title"><h1>Live</h1><small>Cả band chạy chung một đồng hồ</small></div></header><div class="content settings">${body}</div>`;
  // member, not in a show yet: keep checking whether the Leader has opened it, and offer a one-tap join
  if ($('#lvfind', view)) {
    const box = $('#lvfind', view); let timer = 0;
    const paintFind = (r) => {
      if (!box.isConnected) return;
      if (r.open) box.innerHTML = `<span class="ldot on"></span><div><b>Buổi diễn đang mở</b><small>Leader: ${esc(r.leader || 'Leader')}${r.n != null ? ` · ${r.n} người đã vào` : ''}</small></div><button class="btn primary" data-sx="join">Vào ngay</button>`;
      else if (r.unsure) box.innerHTML = `<span class="ldot"></span><div><b>Chưa thấy Leader</b><small>Có thể mạng đang chặn kết nối trực tiếp — thử cùng Wi-Fi với Leader. App tự kiểm tra lại.</small></div>`;
      else if (r.err === 'net') box.innerHTML = `<span class="ldot"></span><div><b>Chưa có mạng</b><small>Cần 4G hoặc Wi-Fi có internet để thấy buổi diễn.</small></div>`;
      else box.innerHTML = `<span class="ldot"></span><div><b>Chưa có buổi diễn nào đang mở</b><small>Khi Leader mở, buổi diễn hiện ở đây — app tự kiểm tra mỗi vài giây.</small></div>`;
      box.classList.toggle('open', !!r.open);
    };
    const tick = async () => {
      if (!box.isConnected || L.live.state.connected || L.live.state.want) { L.stopProbe(); return; }
      if (!document.hidden && navigator.onLine !== false) { try { paintFind(await L.probeShow(code)); } catch {} } else if (navigator.onLine === false) paintFind({ err: 'net' });
      if (box.isConnected) timer = setTimeout(tick, 5000); else L.stopProbe();
    };
    tick();
  }

  view.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sx]'); if (!b) return;
    unlockAudio();
    const nm = $('#lvname', view)?.value.trim() || name || 'Thành viên';
    localStorage.setItem('br.live.name', nm);
    const mi = $('#lvminus', view); if (mi) localStorage.setItem('br.live.minus', mi.checked ? '1' : '0');
    const ri = $('#lvrelay', view); if (ri) L.setRelayForced(ri.checked);
    const a = b.dataset.sx;
    if (a === 'join') L.connect({ role: 'member', name: nm, inst: prefs.role, mode: 'online', code });
    if (a === 'joinlan') L.connect({ role: 'member', name: nm, inst: prefs.role, mode: 'lan' });
    if (a === 'lead') L.connect({ role: 'leader', name: nm === 'Thành viên' ? 'Leader' : nm, inst: prefs.role, mode: 'online', code });
    if (a === 'leadlan') L.connect({ role: 'leader', name: nm === 'Thành viên' ? 'Leader' : nm, inst: prefs.role, mode: 'lan' });
    if (a === 'endshow') { if (!confirm('Kết thúc buổi diễn? Máy thành viên sẽ thoát khỏi buổi diễn.')) return; L.command('end', {}); setTimeout(() => { L.stopDrift(); L.disconnect(); }, 400); return; }
    if (a === 'leave') { L.stopDrift(); L.disconnect(); }
    if (a === 'golan') {
      const base = lib.live.url.replace(/\/+$/, '');
      location.href = `${base}/app/?join=1&name=${encodeURIComponent(nm)}&inst=${encodeURIComponent(prefs.role || '')}&minus=${localStorage.getItem('br.live.minus') || '0'}#/sync`;
    }
  });
  $('#lvrelay', view)?.addEventListener('change', (e) => L.setRelayForced(e.target.checked));
  $('#lvminus2', view)?.addEventListener('change', (e) => { localStorage.setItem('br.live.minus', e.target.checked ? '1' : '0'); if (player) applyLiveToPlayer(player); });
  $('#lvsound', view)?.addEventListener('change', (e) => { L.setSound(e.target.checked); if (player) player.setOutput(e.target.checked); });
  $('#lvlat', view)?.addEventListener('input', (e) => { const v = +e.target.value; $('#latv', view).textContent = (v > 0 ? '+' : '') + v; L.setManualMs(v); });
  if (role === 'leader') {
    const sel = $('#lvsl', view);
    const up = lib.setlists.filter(s => (daysUntil(s.date) ?? 0) >= 0).sort((a, b) => (a.date || '').localeCompare(b.date || ''))[0];
    if (up) sel.value = up.id;
    let media = null; // which Backing/Count files exist on this Mac
    const badge = (sg) => {
      if (!canTracks() || !sg) return '';
      const tr = sg.tracks || {}; const ok = (k) => tr[k] && (!media || media[sg.id + '/' + k] > 0);
      const b = tr.backing;
      return `<span class="trk">${ok('backing') ? '<i class="ok">Backing</i>' : tr.backing ? '<i class="bad">Thiếu file backing trên máy</i>' : '<i>Chỉ click</i>'}${ok('count') ? '<i class="ok">Count</i>' : ''}${b?.sr ? `<i>${b.sr / 1000} kHz${b.bits ? ' · ' + b.bits + '-bit' : ''}</i>` : ''}</span>`;
    };
    const TS = ['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '12/8'];
    let editing = null; // song index whose count-in editor is open
    const ciLine = (sl, i, sg) => {
      const c = getCi(sl.id, i, sg.id); const tm = tempoMarkers(sg)[0] || { bpm: sg.bpm, timeSig: sg.timeSig };
      if (editing === i) {
        const cur = c || { bars: Math.max(0, +sg.countIn || 0), bpm: 0, ts: '' };
        return `<div class="cied" data-ci="${i}"><span class="cied-t">Đếm vào trước <b>${esc(sg.title)}</b></span>
          <div class="cif"><small>Số ô</small><div class="cistep"><button data-cs="-1">−</button><b class="cin">${cur.bars}</b><button data-cs="1">+</button></div></div>
          <div class="cif"><small>Tempo</small><input class="cibpm" type="number" min="30" max="300" inputmode="numeric" placeholder="theo bài · ${tm.bpm || '?'}" value="${cur.bpm || ''}"></div>
          <div class="cif"><small>Nhịp</small><select class="cits"><option value="">theo bài · ${esc(tm.timeSig || '4/4')}</option>${TS.map(t => `<option ${cur.ts === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
          <div class="cibtns"><button class="btn small primary" data-cok="${i}">Xong</button>${c ? `<button class="btn small ghost" data-cdel="${i}">Bỏ đếm vào</button>` : ''}</div></div>`;
      }
      return `<button class="cirow ${c ? 'on' : ''}" data-ced="${i}">${c ? `⏱ Đếm vào <b>${c.bars} ô</b> · ${c.bpm || tm.bpm} BPM${c.bpm ? '' : ' (theo bài)'} · ${c.ts || tm.timeSig}` : '＋ Thêm đếm vào'}</button>`;
    };
    const drawSongs = () => {
      const sl = S.setlistById(sel.value); const box = $('#lvsongs', view);
      if (!sl) { box.innerHTML = ''; return; }
      let i = -1, total = 0; const html = [];
      sl.items.forEach((it, idx) => {
        if (it.type === 'break') { html.push(`<div class="lvbrk">${+it.bars > 0 ? `⏸ Nghỉ ${+it.bars} ô${it.label ? ' · ' + esc(it.label) : ''} — tự vào bài sau` : `⏸ ${esc(it.label || 'Nghỉ tự do')} — dừng, chờ Leader bấm ▶`}</div>`); total += breakLen(sl, idx); return; }
        i++; const sg = S.songById(it.songId); if (!sg) return;
        const c = getCi(sl.id, i, sg.id); total += songLen(sg) + ciDurMs(c, sg) / 1000;
        html.push(ciLine(sl, i, sg));
        html.push(`<div class="row lvrow"><button class="lvload" data-load="${i}"><span class="num">${i + 1}</span><div class="row-main"><b>${esc(sg.title)}</b><small>${esc([it.key || sg.key, sg.bpm ? sg.bpm + ' BPM' : '', sg.timeSig, it.note].filter(Boolean).join(' · '))}</small>${badge(sg)}</div></button><button class="lvgo" data-start="${i}" aria-label="Bắt đầu từ bài này" title="Bắt đầu từ bài này">${ICON.play}</button></div>`);
      });
      box.innerHTML = html.join('') + `<div class="lvtotal">${i + 1} bài · khoảng ${fmtDurS(total)} (gồm đếm vào và đoạn nghỉ có số ô)</div>`;
      const first = songItems(sl)[0]; const fs = first && S.songById(first.songId); const c0 = fs && getCi(sl.id, 0, fs.id);
      $('#lvstartsub', view).textContent = fs ? `Bài 1: ${fs.title} · ${c0 ? `đếm vào ${c0.bars} ô ở ${c0.bpm || fs.bpm} BPM` : 'không đếm vào (bấm "＋ Thêm đếm vào" để thêm)'} · chạy liền tới hết setlist` : 'Setlist chưa có bài';
      $('#lvstart', view).disabled = !fs; preloadSong(fs);
    };
    sel.onchange = () => { editing = null; drawSongs(); }; drawSongs();
    if (canTracks()) fetch('/api/media-check').then(r => r.json()).then(j => { media = j.files; drawSongs(); }).catch(() => {});
    $('#lvsongs', view).addEventListener('click', (e) => {
      const sl = S.setlistById(sel.value); if (!sl) return; const items = songItems(sl);
      const ed = e.target.closest('[data-ced]'); if (ed) { editing = +ed.dataset.ced; drawSongs(); return; }
      const box = e.target.closest('.cied');
      if (box) {
        const i = +box.dataset.ci; const sg = S.songById(items[i]?.songId); if (!sg) return;
        const st = e.target.closest('[data-cs]'); if (st) { const n = $('.cin', box); n.textContent = Math.max(0, Math.min(16, +n.textContent + +st.dataset.cs)); return; }
        if (e.target.closest('[data-cok]')) { setCi(sl.id, i, sg.id, { bars: +$('.cin', box).textContent, bpm: +$('.cibpm', box).value || 0, ts: $('.cits', box).value }); editing = null; drawSongs(); return; }
        if (e.target.closest('[data-cdel]')) { setCi(sl.id, i, sg.id, null); editing = null; drawSongs(); return; }
        return;
      }
      const g = e.target.closest('[data-start]'); if (g) { leaderStart(sel.value, +g.dataset.start); return; } const b = e.target.closest('[data-load]'); if (b) leaderLoad(sel.value, +b.dataset.load);
    });
    $('#lvstart', view).addEventListener('click', () => leaderStart(sel.value, 0));
    if (st.mode === 'lan') fetch('/api/status').then(r => r.json()).then(async (j) => {
      const urls = (j.lan || []).map(u => u + '#/sync');
      $('#lanurls', view).innerHTML = urls.map(u => `<div><span class="kbd">${esc(u)}</span></div>`).join('') || 'Không thấy địa chỉ Wi-Fi của Mac — hãy bật Wi-Fi/hotspot.';
      const qrlib = await loadQr();
      if (qrlib && urls[0]) { const q = qrlib(0, 'M'); q.addData(urls[0]); q.make(); $('#qr', view).innerHTML = q.createSvgTag({ cellSize: 4, margin: 1 }); }
    }).catch(() => {});
  }
  if ($('#outpanel', view)) renderOutputPanel($('#outpanel', view));
  let t = null; const deb = () => { clearTimeout(t); t = setTimeout(() => {
    if (document.body.dataset.view !== 'sync') return;
    const box = $('#lvmem', view); if (!box) return route();
    box.innerHTML = memberRows(); const c = $('#lvcount', view); if (c) c.textContent = st.members.length; const c2 = $('#lvcount2', view); if (c2) c2.textContent = st.members.filter(m => m.role === 'member').length;
  }, 300); };
  L.live.addEventListener('presence', deb);
  return () => L.live.removeEventListener('presence', deb);
}

/* ---------------- boot ---------------- */
{
  const tb = $('#tabbar');
  tb.insertAdjacentHTML('beforeend', `<a href="#/sync" data-tab="sync"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2.5"/><path d="M16.2 7.8a6 6 0 0 1 0 8.4M7.8 16.2a6 6 0 0 1 0-8.4M19 5a10 10 0 0 1 0 14M5 19A10 10 0 0 1 5 5"/></svg><span>Live</span></a>`);
  tb.style.gridTemplateColumns = 'repeat(5, 1fr)';
}
if (new URLSearchParams(location.search).get('leader') === '1') localStorage.setItem('br.live.leaderDevice', '1');
// Joined from the band app ("Vào buổi diễn"): ?join=1&name=..&inst=..&minus=..
{
  const qp = new URLSearchParams(location.search);
  if (qp.get('join') === '1' && L.liveAvailable()) {
    const nm = qp.get('name') || localStorage.getItem('br.live.name') || 'Thành viên';
    localStorage.setItem('br.live.name', nm);
    if (qp.has('inst')) S.setPrefs({ role: qp.get('inst') });
    if (qp.has('minus')) localStorage.setItem('br.live.minus', qp.get('minus'));
    history.replaceState(history.state, '', location.pathname + (location.hash || '#/sync'));
    L.connect({ role: 'member', name: nm, inst: S.getPrefs().role, mode: 'lan' });
    const ov = document.createElement('button'); ov.id = 'tapaudio'; ov.textContent = 'Chạm để bật âm thanh và vào buổi diễn';
    ov.onclick = () => { unlockAudio(); ov.remove(); };
    document.body.appendChild(ov);
  } else if (L.savedSession()) { // this tab was in a show and got reloaded: rejoin (after a tap if audio is locked, so playback resumes in time)
    const w = L.savedSession(); const go = () => L.connect(w);
    if (getCtx().state === 'running') go();
    else { const ov = document.createElement('button'); ov.id = 'tapaudio'; ov.textContent = 'Chạm để bật âm thanh và vào buổi diễn'; ov.onclick = () => { unlockAudio(); ov.remove(); go(); }; document.body.appendChild(ov); }
  }
}
window.addEventListener('hashchange', route);
// the audio engine was frozen (phone call, lock screen, another app…) and got rebuilt: drop everything bound to the old one and redraw
window.addEventListener('br-devfail', () => toast('Không mở được thiết bị ra đã chọn (đã rút?) — kênh đó đang phát ra thiết bị mặc định'));
window.addEventListener('br-ctx-reset', () => {
  try { haltAll(); } catch {}
  try { player?.dispose?.(); } catch {} player = null; playerSongId = null;
  try { nextUp?.p?.dispose?.(); } catch {} nextUp = null;
  try { liveMm?.stop(); } catch {} liveMm = null;
  try { metro.stop(); } catch {}
  route(); toast('Âm thanh vừa được khởi động lại — bấm ▶ lần nữa', 3500);
});
document.addEventListener('pointerdown', () => unlockAudio(), { once: true });
updateNetBadge();
S.init().then(() => { route(); if (navigator.onLine) S.sync({ silent: true }); });

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw && nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) nw.postMessage('skipWaiting');
      });
    });
    // a home-screen app can stay open for days: look for a new version when it comes back to the screen,
    // when the network returns, and every 10 minutes
    const check = () => { if (navigator.onLine) reg.update().catch(() => {}); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { shownAt = Date.now(); check(); } });
    addEventListener('online', check); setInterval(check, 10 * 60 * 1000);
  }).catch(() => {});
  // new version activates by itself; reload right away when nothing is playing / no show in progress
  const bootAt = Date.now(); let reloaded = false, shownAt = 0, pending = false; const hadController = !!navigator.serviceWorker.controller;
  const busy = () => player?.playing || document.body.dataset.view === 'live' || metro.running || liveMm?.running || chain.timers.length || L.isActive?.();
  const doReload = () => { reloaded = true; location.reload(); };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded || !hadController) return; // first install: nothing to refresh
    if (!busy() && (Date.now() - bootAt < 8000 || Date.now() - shownAt < 8000)) { doReload(); return; }
    pending = true; const b = $('#update'); b.classList.add('show'); b.onclick = doReload;
  });
  // update waiting: apply it the next time the app is opened and idle
  document.addEventListener('visibilitychange', () => { if (pending && !reloaded && document.visibilityState === 'visible' && !busy()) doReload(); });
}
