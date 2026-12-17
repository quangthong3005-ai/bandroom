import { StemPlayer, unlockAudio, GridMetronome, getCtx, TapTempo, parseRate } from '/app/js/audio.js';
import { renderOutputPanel } from '/app/js/outputs.js';
import { renderChart, chartPrintHtml } from '/app/js/chart.js';
import { chartLayout, transposeChord, transposeKey, timing, parseTimeSig, buildTimeline, barAt, tempoMarkers, breakSong, prerollDur, chartToText, textToChart, parseChordTokens, songEstimate, songEstimateCached, tempoMarkersCached, fmtDurS, durSrcLabel } from '/app/js/theory.js';
import { openScoreEditor } from './score-editor.js';
import * as CG from '/app/js/countgen.js';
import { lyricBars } from '/app/js/lyrics.js';
import * as SC from '/app/js/score.js';
import { startI18n, getLang, setLang, LANGS, t } from '/app/js/i18n.js';
startI18n();
{ const ls = document.getElementById('lang'); if (ls) { ls.value = getLang(); ls.onchange = () => setLang(ls.value); } }
const $ = (s, e = document) => e.querySelector(s);
const $$ = (s, e = document) => [...e.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtT = (s) => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0'); };
const fmtMB = (b) => (b / 1e6).toFixed(1) + ' MB';
const toast = (m, ms = 2800) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms); };

const SLOTS = [
  ['drums', 'Drums', '#E5484D'], ['bass', 'Bass', '#7C5CFC'], ['guitar', 'Guitar', '#F08C00'], ['keys', 'Keys', '#0090FF'],
  ['others', 'Others', '#12A594'], ['vocal', 'Guide vocal', '#D6409F'], ['click', 'Click / Count', '#64748B'],
];
const SLOT_ORDER = SLOTS.map(s => s[0]);
const slotColor = (n) => (SLOTS.find(s => n.startsWith(s[0])) || [0, 0, '#12A594'])[2];
function guessSlot(filename) {
  const n = filename.toLowerCase();
  if (/click|count|metro|cue|guide.?count/.test(n)) return 'click';
  if (/drum|kick|snare|kit|overhead|\bperc/.test(n)) return 'drums';
  if (/bass|\bbs\b/.test(n)) return 'bass';
  if (/gtr|guitar|guit/.test(n)) return 'guitar';
  if (/key|piano|synth|pad|organ|rhodes|epiano|\bep\b/.test(n)) return 'keys';
  if (/vox|vocal|voc|lead|bvs|choir/.test(n)) return 'vocal';
  return 'others';
}

let lib = null;
let side = 'songs';
let sel = null; // {kind:'song'|'setlist', id}

/* ---------- persistence ---------- */
// Only what changed goes to the server (a library of thousands of songs is ~20 MB): songs whose updatedAt moved since
// the last save (+ the song open in the editor), deleted ids, setlists and the top-level settings.
let saveT = null, saving = Promise.resolve();
let sentAt = new Map(); // song id -> updatedAt the server has
const markSent = (songs) => { for (const x of songs) sentAt.set(x.id, x.updatedAt || ''); };
function save(now = false) {
  clearTimeout(saveT);
  const go = () => {
    saving = saving.then(async () => {
      if (sel?.kind === 'song') { const cur = lib.songs.find(x => x.id === sel.id); if (cur) cur.updatedAt = new Date().toISOString(); }
      const ids = new Set(lib.songs.map(x => x.id));
      const songs = lib.songs.filter(x => sentAt.get(x.id) !== (x.updatedAt || '') || !sentAt.has(x.id) || (sel?.kind === 'song' && sel.id === x.id));
      const deleted = [...sentAt.keys()].filter(id => !ids.has(id));
      const { songs: _all, files: _f, version: _v, seq: _q, ...top } = lib;
      const snap = songs.map(x => ({ id: x.id, updatedAt: x.updatedAt || '' }));
      const r = await fetch('/api/library', { method: 'PUT', body: JSON.stringify({ ...top, patch: 1, songs, deleted }) });
      if (!r.ok) throw new Error(r.status === 403 ? 'không có quyền' : 'HTTP ' + r.status);
      const fresh = await r.json();
      markSent(snap); for (const id of deleted) sentAt.delete(id);
      // keep editor state, take server-computed fields
      for (const s of fresh.songs) { const mine = lib.songs.find(x => x.id === s.id); if (mine) { mine.duration = s.duration; mine.stems = s.stems; mine.sheets = s.sheets; } }
      lib.files = fresh.files; lib.version = fresh.version;
      const el = $('.saved'); if (el) { el.textContent = 'Đã lưu ✓'; setTimeout(() => el && (el.textContent = ''), 1500); }
      renderList(); status();
    }).catch(e => toast('Lỗi lưu: ' + e.message));
    return saving;
  };
  if (now) return go();
  saveT = setTimeout(go, 500);
}

async function updateApp() {
  if (!confirm('Cập nhật BandRoom lên bản mới nhất? Admin sẽ tự khởi động lại (thư viện đang sửa được giữ nguyên).')) return;
  const b = $('#updbtn'); if (b) { b.disabled = true; b.textContent = 'Đang cập nhật…'; }
  try {
    await save(true);
    const r = await (await fetch('/api/update', { method: 'POST' })).json();
    if (!r.ok) { alert('Không cập nhật được:\n' + r.log); status(); return; }
    toast('Đã tải bản mới — đang khởi động lại…', 8000);
    for (let k = 0; k < 60; k++) { await new Promise(r => setTimeout(r, 500)); try { const x = await fetch('/api/status', { cache: 'no-store' }); if (x.ok && k > 2) { location.reload(); return; } } catch {} }
    toast('Admin chưa chạy lại — hãy mở lại BandRoom Admin.command', 10000);
  } catch (e) { toast('Lỗi cập nhật: ' + e.message, 8000); }
}

async function status() {
  const s = await (await fetch('/api/status')).json();
  const total = Object.values(lib.files || {}).reduce((n, f) => n + f.size, 0);
  const parts = [`${lib.songs.length} bài · ${fmtMB(total)}`];
  parts.push(s.converter ? 'backing gốc lưu trong media/' : '<span class="warn">chưa có afconvert/ffmpeg — AIFF sẽ không tự đổi sang WAV</span>');
  if (!s.git) parts.push('<span class="warn">thư mục chưa là git repo</span>');
  else parts.push(s.git.changes ? `<span class="warn">${s.git.changes} thay đổi chưa publish</span>` : 'đã publish hết');
  if (s.update?.behind) parts.unshift(`<button class="btn tiny upd" id="updbtn">⬆ Có bản mới — cập nhật</button>`);
  $('#status').innerHTML = parts.join('<br>');
  $('#updbtn')?.addEventListener('click', updateApp);
  $('#status').title = (s.lan || []).map(u => 'Thử trên điện thoại cùng Wi-Fi: ' + u).join('\n');
}

/* ---------- side list ---------- */
// search: lowercase, no diacritics ("mua sai gon" finds "Mưa Sài Gòn"); key cached per song until its text changes
const fold = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
const qkeys = new WeakMap();
const searchKey = (s) => { const src = `${s.title} ${s.artist} ${s.key}`; let m = qkeys.get(s); if (!m || m.src !== src) { m = { src, k: fold(src) }; qkeys.set(s, m); } return m.k; };
const collator = new Intl.Collator('vi');
const findSongs = (f) => { const t = fold(f); return lib.songs.filter(s => !t || searchKey(s).includes(t)).sort((a, b) => collator.compare(a.title || '', b.title || '')); };
// long lists are drawn in chunks as they scroll into view; a re-render keeps as many rows as were shown
function chunked(box, items, rowHtml, { key, step = 150, empty = '' }) {
  const st = box._ck && box._ck.key === key ? box._ck : { key, shown: step };
  st.items = items; box._ck = st;
  const n = Math.min(items.length, Math.max(step, st.shown));
  box.innerHTML = items.slice(0, n).map(rowHtml).join('') + (n < items.length ? '<div class="more-sentinel" style="height:1px"></div>' : '') || empty;
  st.shown = n;
  box._io?.disconnect();
  const sen = box.querySelector('.more-sentinel'); if (!sen) return;
  box._io = new IntersectionObserver((en) => {
    if (!en.some(e => e.isIntersecting)) return;
    const from = st.shown, to = Math.min(st.items.length, from + step); st.shown = to;
    sen.insertAdjacentHTML('beforebegin', st.items.slice(from, to).map(rowHtml).join(''));
    if (to >= st.items.length) { box._io.disconnect(); sen.remove(); }
  }, { rootMargin: '800px 0px' });
  box._io.observe(sen);
}
let listSide = null;
function renderList() {
  const f = $('#filter').value;
  const list = $('#list'); listSide = side;
  if (side === 'songs') {
    chunked(list, findSongs(f), (s) => { const e = songEstimateCached(s); return `<div class="item ${sel?.kind === 'song' && sel.id === s.id ? 'active' : ''}" data-id="${esc(s.id)}">
        <span class="dots">${s.sheets.length ? '📄' : ''}${s.stems.length ? ' 🎚' + s.stems.length : ''}</span>
        <b>${esc(s.title)}</b><small>${esc(s.artist || '—')} · ${s.key || '?'} · ${s.bpm || '?'} BPM${e.sec ? ' · ' + fmtT(e.sec) : ''}</small></div>`; }, { key: 'songs|' + f, empty: '<div class="placeholder">Chưa có bài</div>' });
  } else {
    const t = fold(f);
    chunked(list, lib.setlists.filter(s => !t || fold(`${s.name} ${s.venue}`).includes(t)).sort((a, b) => (b.date || '').localeCompare(a.date || '')),
      (s) => `<div class="item ${sel?.kind === 'setlist' && sel.id === s.id ? 'active' : ''}" data-id="${esc(s.id)}">
        <b>${esc(s.name)}</b><small>${s.date || 'chưa có ngày'} · ${esc(s.venue || '')} · ${s.items.filter(i => i.type !== 'break').length} bài</small></div>`, { key: 'sl|' + f, empty: '<div class="placeholder">Chưa có setlist</div>' });
  }
}
$('#list').addEventListener('click', (e) => { const it = e.target.closest('.item'); if (!it) return; open(side === 'songs' ? 'song' : 'setlist', it.dataset.id); });
{ let ft = 0; $('#filter').addEventListener('input', () => { clearTimeout(ft); ft = setTimeout(renderList, 100); }); }
$$('.tabs button').forEach(b => b.onclick = () => { side = b.dataset.side; $$('.tabs button').forEach(x => x.classList.toggle('active', x === b)); renderList(); });
$('#add').onclick = async () => {
  if (side === 'songs') {
    const title = prompt('Tên bài hát?'); if (!title) return;
    const { id } = await (await fetch('/api/new-id?title=' + encodeURIComponent(title))).json();
    lib.songs.push({ id, title, artist: '', key: '', bpm: 0, timeSig: '4/4', offset: 0, notes: '', markers: [], sheets: [], stems: [] });
    await save(true); open('song', id);
  } else {
    const name = prompt('Tên setlist / buổi diễn?'); if (!name) return;
    const { id } = await (await fetch('/api/new-id?kind=setlist&title=' + encodeURIComponent(name))).json();
    lib.setlists.push({ id, name, date: new Date().toISOString().slice(0, 10), time: '', venue: '', notes: '', items: [] });
    await save(true); open('setlist', id);
  }
};
$('#band').addEventListener('input', (e) => { lib.band = e.target.value; save(); });
$('#liveurl').addEventListener('change', (e) => { const v = e.target.value.trim().replace(/\/+$/, '').replace(/\/app$/, ''); e.target.value = v; lib.live = { ...(lib.live || {}), url: v ? (/^https?:\/\//.test(v) ? v : 'http://' + v) : undefined }; e.target.value = lib.live.url || ''; save(); toast('Đã lưu — bấm Publish để gửi cho band'); });
$('#liveip').onclick = async () => { const j = await (await fetch('/api/status')).json(); const u = (j.lan || [])[0]; if (!u) return toast('Mac chưa kết nối Wi-Fi/LAN nào'); $('#liveurl').value = u.replace(/\/app\/?$/, ''); $('#liveurl').dispatchEvent(new Event('change')); };

function open(kind, id) {
  sel = { kind, id };
  if (listSide === (kind === 'song' ? 'songs' : 'setlists')) { $$('#list .item.active').forEach(x => x.classList.remove('active')); $$('#list .item').find(x => x.dataset.id === id)?.classList.add('active'); }
  else renderList();
  document.body.classList.add('m-open'); window.scrollTo(0, 0); // phones: show the editor full-screen, list comes back with ←
  if (kind === 'song') songEditor(lib.songs.find(s => s.id === id));
  else setlistEditor(lib.setlists.find(s => s.id === id));
  history.replaceState(null, '', `#${kind}/${id}`);
}

/* ---------- upload ---------- */
function upload(file, params, onProgress) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('PUT', '/api/upload?' + new URLSearchParams({ ...params, filename: file.name }));
    x.upload.onprogress = (e) => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
    x.onload = () => { const r = JSON.parse(x.responseText || '{}'); x.status < 300 ? ok(r) : no(new Error(r.error || x.status)); };
    x.onerror = () => no(new Error('network'));
    x.send(file);
  });
}
const audioDuration = (file) => new Promise((ok) => { const a = new Audio(); const u = URL.createObjectURL(file); a.preload = 'metadata'; a.src = u; a.onloadedmetadata = () => { ok(isFinite(a.duration) ? a.duration : 0); URL.revokeObjectURL(u); }; a.onerror = () => ok(0); });

function freshMain() { const o = $('#main'); const n = o.cloneNode(false); o.replaceWith(n); return n; }
/* ---------- song editor ---------- */
const SECTION_NAMES = ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Bridge', 'Interlude', 'Solo', 'Outro', 'Break', 'Tag', 'Coda'];
let adminPlayer = null, mixRaf = 0, adminMm = null, mmRaf = 0, adminCount = null;
const countFor = (song) => { if (!song.chart?.sections?.length || !song.bpm) { adminCount?.dispose(); adminCount = null; return null; } if (!adminCount) adminCount = new CG.CountVoice(song); else adminCount.setSong(song); return adminCount; };
function stopAdminMm() { cancelAnimationFrame(mmRaf); if (adminMm) { adminMm.stop(); adminMm = null; } adminCount?.cut(); }
function disposeMixer() { cancelAnimationFrame(mixRaf); stopAdminMm(); if (adminPlayer) { adminPlayer.dispose(); adminPlayer = null; } }

function songEditor(song) {
  if (!song) return;
  disposeMixer();
  const main = freshMain();
  main.innerHTML = `
    <div class="songhead"><h2>${esc(song.title)}</h2><button class="btn danger small owner-only" id="delsong2" title="Xoá bài khỏi thư viện">🗑 Xoá bài</button></div><div class="durline" id="durline"></div><div class="help">ID: ${esc(song.id)} · thư mục public/content/songs/${esc(song.id)}/</div>
    <div class="card"><h3>Thông tin</h3>
    <div class="grid">
      <label class="c3">Tên bài<input data-f="title" value="${esc(song.title)}"></label>
      <label class="c3">Ca sĩ / nghệ sĩ gốc<input data-f="artist" value="${esc(song.artist)}"></label>
      <label class="c1">Key<input data-f="key" value="${esc(song.key)}" placeholder="Am"></label>
      <label class="c1">BPM<input data-f="bpm" type="number" step="0.01" value="${song.bpm || ''}"></label>
      <label class="c1">Nhịp<select data-f="timeSig">${['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '12/8'].map(t => `<option ${song.timeSig === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="c1" title="Số ô đếm vào mặc định khi thành viên tập bài này (mỗi thành viên tự đổi được trên máy mình). Buổi diễn dùng phần đếm vào của setlist.">Đếm vào khi tập (ô)<input data-f="countIn" type="number" min="0" max="16" step="1" value="${song.countIn || 0}"></label>
      <label class="c1 owner-only" title="Chỉ điền nếu chính file backing đã có sẵn N ô click/đếm trước intro. App tự cộng vào 'Ô 1 bắt đầu lúc'. Không có thì để 0.">Ô click có sẵn trong file<input data-f="preroll" type="number" min="0" max="64" step="1" value="${song.preroll || 0}"></label>
      <label class="c1 owner-only" title="Thời điểm (giây) của phách 1 ô 1 (đầu intro) trong file backing">Ô 1 bắt đầu lúc (giây)<input data-f="offset" type="number" step="0.001" value="${song.offset || 0}"></label>
      <label class="c2">Thời lượng (khi chưa có backing)<input data-f="durationManual" placeholder="m:ss" value="${song.durationManual ? fmtT(song.durationManual) : ''}"></label>
      <label class="c6">Ghi chú hiện trên sheet<input data-f="notes" value="${esc(song.notes)}" placeholder="VD: Capo 2 · intro piano solo"></label>
      <label class="c6">Lời bài hát <span class="help">[Verse] để chia đoạn · dấu <b>|</b> (hoặc xuống dòng) = sang ô nhịp kế tiếp</span><textarea data-f="lyrics" rows="8" class="lyr-ed" placeholder="[Verse 1]\nHolding me back | gravity's holding me back\nI want you to | hold out the palm of your hand">${esc(song.lyrics || '')}</textarea></label>
      <div class="c6 trrow"><b>Transpose cả bài</b><span class="help">Đổi hẳn hợp âm + key gốc theo semitone (thành viên vẫn tự transpose riêng được)</span><button class="btn small" data-trall="-1">−1 semitone</button><span class="trnow">Key <b>${esc(song.key || '—')}</b></span><button class="btn small" data-trall="1">+1 semitone</button></div>
    </div>
    <div class="row-actions"><button class="btn danger owner-only" id="delsong">Xoá bài</button><span class="saved"></span></div></div>

    <div class="card"><h3>Cấu trúc & hợp âm (theo ô nhịp)<span class="sp"></span>
      <button class="btn tiny" id="chtext">Nhập nhanh bằng chữ</button><button class="btn tiny blue owner-only" id="chpdf">Xuất PDF hợp âm</button><button class="btn tiny blue owner-only" id="chscore">Xuất sang sheet</button></h3>
      <div class="ch-wrap"><div id="cheditor"></div><div class="ch-right">
        <div class="ametro" id="ametro">
          <button class="mx-play" id="amgo" title="Chạy metronome theo marker nhịp/tempo của bài">▶</button>
          <div class="am-info"><b id="ambpm">–</b><small id="amts">BPM</small></div>
          <div class="am-dots" id="amdots"></div>
          <div class="am-pos" id="ampos">Bấm ▶ hoặc bấm vào một ô bên dưới</div>
          <div class="am-ctl">
            <select id="amfrom" title="Bắt đầu từ"></select>
            <select id="amrate" title="Chia click"><option value="1">×1</option><option value="2">×2</option><option value="3">×3</option><option value="0.5">÷2</option><option value="1/3">÷3 (6/8, 12/8)</option></select>
            <select id="amci" title="Đếm vào"><option value="0">Không đếm</option><option value="1" selected>Đếm 1 ô</option><option value="2">Đếm 2 ô</option></select>
            <input type="range" id="amvol" min="0" max="1.5" step="0.01" value="0.9" title="Âm lượng">
          </div>
          <div class="am-tap">
            <button class="tapbtn" id="amtap" title="Gõ theo nhịp (hoặc phím T)">TAP</button>
            <div class="am-tapv"><b id="amtapv">–</b><small id="amtapn">Gõ ≥ 4 lần · phím T</small></div>
            <select id="amtapto" title="Đặt BPM vào"></select>
            <select id="amtapr" title="Làm tròn"><option value="1">Số nguyên</option><option value="0.5">0.5</option><option value="0.1">0.1</option></select>
            <button class="btn tiny blue" id="amtapok" disabled>Đặt</button>
          </div>
        </div>
        <div class="ch-prev" id="chprev"></div></div></div>
    </div>

    <div class="card owner-only"><h3>Backing track & Count</h3>
    <div class="help" style="margin:-4px 0 10px">Mỗi bài 2 file, xuất từ cùng một điểm bắt đầu. File gốc giữ nguyên (không nén, không đổi sample rate), chỉ lưu trên Mac này ở thư mục <b>media/</b>, không đưa lên GitHub. Thành viên chỉ nhận sheet + thanh chạy.</div>
    <div class="stems" id="tracks"></div>
    <div class="cgbox" id="cgbox"><div class="cg-head"><b>Count do app tạo từ chord chart</b><span class="help">App đã tự đọc Count (tên đoạn + 1 2 3 4) khi phát, không cần gắn file. Chỉ tạo file khi muốn dùng ngoài app.</span></div>
      <div class="row-actions"><label class="cg-opt">Đếm trước mỗi đoạn <select id="cg-bars"><option value="1">1 ô</option><option value="2">2 ô</option></select></label>
      <label class="cg-opt"><input type="checkbox" id="cg-half" checked> “1 . 2 .” trước Intro</label>
      <button class="btn small blue" id="cg-make">Xem trước / xuất file</button></div><div id="cg-out"></div></div>
    <div id="trkcheck"></div>
    <div id="legacystems"></div>
    <h3>Nghe thử & căn "Ô 1 bắt đầu lúc"</h3><div id="mixer"></div>
    <div id="aoutpanel"></div></div>

    <div class="card owner-only"><h3>Sheet & bản nhạc<span class="sp"></span><button class="btn tiny blue" id="newscore">Soạn bản nhạc mới</button></h3>
    <div class="drop" id="sheetdrop">Kéo thả sheet PDF / PNG / JPG vào đây hoặc bấm để chọn<input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp" hidden></div>
    <div class="sheets" id="sheets"></div>
    <div class="help">Thứ tự hiện trong app: chord chart (nếu có) → các sheet theo thứ tự ở đây. Bản nhạc soạn trong BandRoom có thanh chạy theo backing track.</div></div>`;

  main.addEventListener('input', (e) => {
    const f = e.target.dataset.f; if (!f) return;
    let v = e.target.value;
    if (f === 'bpm' || f === 'offset') v = +v || 0;
    if (f === 'preroll') v = Math.max(0, Math.min(64, Math.round(+v || 0)));
    if (f === 'countIn') v = Math.max(0, Math.min(16, Math.round(+v || 0)));
    if (f === 'durationManual') { const m = /^(\d+):(\d{1,2})$/.exec(v.trim()); v = m ? +m[1] * 60 + +m[2] : 0; }
    song[f] = v; song.updatedAt = new Date().toISOString();
    if (f === 'title') $('h2', main).textContent = v;
    if (f === 'lyrics') { clearTimeout(main._lyT); main._lyT = setTimeout(() => renderChartEditor(), 400); }
    if (['timeSig', 'bpm', 'offset', 'preroll'].includes(f)) { renderChartEditor(); if (adminPlayer) adminPlayer.setSongInfo(song); }
    save();
  });
  main.addEventListener('click', (e) => {
    const b = e.target.closest('[data-trall]'); if (!b) return; const n = +b.dataset.trall;
    const ch = song.chart; if (!ch?.sections?.length && !song.key) return;
    const nk = song.key ? transposeKey(song.key, n) : '';
    const tr = (c) => transposeChord(c, n, nk || undefined);
    for (const sec of ch?.sections || []) for (const c of sec.chords || []) if (c.c) c.c = tr(c.c);
    if (ch?.pickupChords) ch.pickupChords = ch.pickupChords.map(c => typeof c === 'string' ? tr(c) : (c?.c ? { ...c, c: tr(c.c) } : c));
    if (nk) { song.key = nk; const ki = $('[data-f="key"]', main); if (ki) ki.value = nk; }
    song.updatedAt = new Date().toISOString(); save(); renderChartEditor(); renderList(); { const tn = $('.trnow b', main); if (tn) tn.textContent = nk || '—'; } toast(`Đã transpose ${n > 0 ? '+' : ''}${n} semitone${nk ? ' → key ' + nk : ''}`);
  });
  const delBtn2 = $('#delsong2'); if (delBtn2) delBtn2.onclick = () => $('#delsong').click();
  $('#delsong').onclick = async () => {
    if (!confirm(`Xoá bài "${song.title}" cùng toàn bộ sheet & stems?`)) return;
    disposeMixer();
    lib.songs = lib.songs.filter(s => s !== song);
    lib.setlists.forEach(sl => sl.items = sl.items.filter(i => i.songId !== song.id));
    await fetch('/api/delete-song', { method: 'POST', body: JSON.stringify({ id: song.id }) });
    await save(true); sel = null; renderList(); $('#main').innerHTML = '<div class="placeholder">Đã xoá.</div>';
  };

  /* ----- chord chart editor ----- */
  let preview = null;
  const bpbOf = () => parseTimeSig(song.timeSig).beats;
  const chart = () => (song.chart ||= { pickup: 0, pickupChords: [], sections: [] });
  let textMode = false;
  let lastPr = prerollDur(song);
  function syncPreroll() {
    const pr = prerollDur(song); const d = pr - lastPr; lastPr = pr;
    if (Math.abs(d) < 1e-6) return;
    song.offset = Math.round(Math.max(0, (+song.offset || 0) + d) * 1000) / 1000;
    const fi = $('[data-f="offset"]', main); if (fi) fi.value = song.offset;
    const mo = $('#mxoff', main); if (mo) mo.value = song.offset;
    if (adminPlayer) adminPlayer.setSongInfo(song);
  }
  function showDur() { const el = $('#durline', main); if (!el) return; const e = songEstimate(song);
    el.innerHTML = e.sec ? `Thời lượng ${e.src === 'chart' ? '≈ ' : ''}<b>${fmtDurS(e.sec)}</b> <span>(${durSrcLabel(e.src)}${e.src !== 'chart' && e.chart ? ` · chart ≈ ${fmtDurS(e.chart)}` : ''})</span>` : 'Thời lượng: chưa ước tính được (cần chords chart + BPM, hoặc backing)'; }
  function renderPreview() { showDur();
    syncPreroll();
    preview = renderChart($('#chprev', main), song, { onBarClick: (bar, fromT) => {
      if (adminPlayer?.duration && (adminPlayer.playing || !adminMm)) { adminPlayer.seek(Math.max(0, (+song.offset || 0) + fromT)); return; }
      amStart(fromT);
    } });
    fillFrom();
    if (adminMm) { const t = adminMm.now(); adminMm.setSong(song); amStart(t, true); }
    if ($('#trkcheck', main)) checkTracks();
  }
  // ---- metronome to check the tempo/meter map while editing ----
  function fillFrom() {
    const sel = $('#amfrom', main); if (!sel) return; const cur = sel.value;
    const tl = buildTimeline(song);
    const pr = prerollDur(song, tl);
    sel.innerHTML = (pr ? `<option value="${-pr}">Từ đầu file (click ${song.preroll} ô trước intro)</option>` : '') + (tl.pickup ? `<option value="${tl.pickup.t}">Từ ô lấy đà</option>` : '') + `<option value="0">Từ ô 1</option>` +
      tl.sections.map(x => `<option value="${x.t}">Từ ${esc(x.name || 'đoạn')} (ô ${x.startBar})</option>`).join('');
    if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
    const to = $('#amtapto', main); if (!to) return; const curTo = to.value;
    to.innerHTML = `<option value="song">BPM bài</option>` + (chart().sections || []).map((x, i) => `<option value="${i}">${t('Đoạn')} ${esc(x.name || i + 1)}${x.bpm ? ' (' + x.bpm + ')' : ''}</option>`).join('');
    if ([...to.options].some(o => o.value === curTo)) to.value = curTo;
  }
  function amStart(fromT, keep = false) {
    if (adminPlayer?.playing) adminPlayer.pause();
    unlockAudio();
    const tl = buildTimeline(song);
    if (tl.noTempo) { toast('Bài chưa có BPM'); return; }
    cancelAnimationFrame(mmRaf);
    if (adminMm) adminMm.stop();
    adminMm = adminMm && keep ? adminMm : new GridMetronome(song);
    adminMm.setSong(song);
    adminMm.rate = parseRate($('#amrate', main).value); adminMm.setVol(+$('#amvol', main).value);
    let t = fromT ?? +$('#amfrom', main).value;
    { const cv0 = countFor(song); if (cv0?.leadIn && t <= -prerollDur(song, tl) + 0.01 && +song.preroll > 0) t -= cv0.leadIn - 0.06; } // say the section name one beat before the click bar
    const ci = keep ? 0 : +$('#amci', main).value;
    if (ci) { const b = barAt(tl, Math.max(t, tl.pickup ? tl.pickup.t : 0)); t -= ci * b.full * b.beatDur; }
    const ciTo = ci ? t + ci * barAt(tl, Math.max(t, tl.pickup ? tl.pickup.t : 0)).full * barAt(tl, Math.max(t, tl.pickup ? tl.pickup.t : 0)).beatDur : null;
    adminMm.start(t); const cv = countFor(song);
    $('#amgo', main).textContent = '■';
    const end = tl.end;
    const frame = () => {
      mmRaf = requestAnimationFrame(frame);
      if (!adminMm) return;
      const now = adminMm.now(); cv?.tick(now, 1, true, ciTo);
      preview?.setTime(now >= (tl.pickup ? tl.pickup.t : 0) - 1e-6 ? now : null);
      const b = barAt(tl, now);
      $('#ambpm', main).textContent = b.bpm;
      $('#amts', main).textContent = `BPM · ${b.full}/${b.unit}`;
      const sec = tl.sections.find(x => now >= x.t - 1e-6 && now < x.t + x.dur - 1e-6);
      $('#ampos', main).textContent = now < (tl.pickup ? tl.pickup.t : 0) ? (now >= -prerollDur(song, tl) - 1e-6 && song.preroll ? `Click trước intro · còn ${Math.max(1, Math.ceil(-now / (b.full * b.beatDur) - 1e-6))} ô` : 'Đếm vào…') : b.pickup ? 'Ô lấy đà' : now >= end ? `Hết bài (ô ${b.n}, lặp nhịp cuối)` : `Ô ${b.n}${sec ? ' · ' + sec.name : ''} · phách ${Math.floor((now - b.t) / b.beatDur + 1e-6) + 1}/${b.beats}`;
      for (const x of adminMm.popBeats()) $('#amdots', main).innerHTML = Array.from({ length: x.beats }, (_, i) => `<i class="${i === x.beat ? (i ? 'on' : 'on a') : ''}"></i>`).join('');
    };
    mmRaf = requestAnimationFrame(frame);
  }
  function amStop() { stopAdminMm(); const g = $('#amgo', main); if (g) g.textContent = '▶'; preview?.setTime(null); $('#ampos', main).textContent = 'Đã dừng'; $('#amdots', main).innerHTML = ''; }
  $('#amgo', main).onclick = () => adminMm ? amStop() : amStart();
  $('#amrate', main).onchange = () => adminMm?.setRate(parseRate($('#amrate', main).value));
  $('#amvol', main).oninput = (e) => adminMm?.setVol(+e.target.value);
  $('#amfrom', main).onchange = () => { if (adminMm) amStart(); };
  { const tl0 = buildTimeline(song); $('#ambpm', main).textContent = tl0.noTempo ? '–' : tl0.first.bpm; $('#amts', main).textContent = `BPM · ${tl0.first.ts.beats}/${tl0.first.ts.unit}`; }
  // ---- tap tempo ----
  const tapper = new TapTempo(16);
  let tapFlash = 0;
  function tapRounded() { const r = +$('#amtapr', main).value; return tapper.raw ? Math.round(tapper.raw / r) * r : null; }
  function tapShow() {
    const v = tapRounded(), n = tapper.count;
    $('#amtapv', main).textContent = v ? (+v.toFixed(2)) + ' BPM' : n ? '…' : '–';
    $('#amtapn', main).textContent = n < 2 ? (n ? 'Gõ tiếp…' : 'Gõ ≥ 4 lần · phím T') : `${n} lần gõ${n < 4 ? ' · gõ thêm cho chính xác' : ''} · thô ${tapper.raw.toFixed(2)}`;
    $('#amtapok', main).disabled = !(v && n >= 3);
  }
  function doTap() {
    tapper.tap(); tapShow();
    const b = $('#amtap', main); b.classList.add('hit'); clearTimeout(tapFlash); tapFlash = setTimeout(() => b.classList.remove('hit'), 90);
  }
  $('#amtap', main).addEventListener('pointerdown', (e) => { e.preventDefault(); doTap(); });
  $('#amtap', main).addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) doTap(); } });
  $('#amtapr', main).onchange = tapShow;
  $('#amtapok', main).onclick = () => {
    const v = +tapRounded().toFixed(2); if (!(v >= 20 && v <= 400)) { toast('Tempo ngoài khoảng 20–400'); return; }
    const to = $('#amtapto', main).value;
    if (to === 'song') { song.bpm = v; const inp = $('[data-f="bpm"]', main); if (inp) inp.value = v; }
    else { const sec = chart().sections[+to]; if (!sec) return; sec.bpm = v; }
    song.updatedAt = new Date().toISOString();
    renderChartEditor(); if (adminPlayer) adminPlayer.setSongInfo(song); save();
    toast(`Đã đặt ${v} BPM cho ${to === 'song' ? 'bài' : 'đoạn ' + (chart().sections[+to].name || +to + 1)}`);
    if (!adminMm) { const tl0 = buildTimeline(song); $('#ambpm', main).textContent = tl0.noTempo ? '–' : tl0.first.bpm; $('#amts', main).textContent = `BPM · ${tl0.first.ts.beats}/${tl0.first.ts.unit}`; }
    tapper.reset(); tapShow();
  };
  const onTapKey = (e) => {
    if (!main.isConnected) { document.removeEventListener('keydown', onTapKey); return; }
    if ((e.key !== 't' && e.key !== 'T') || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if (document.querySelector('.se') || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    e.preventDefault(); doTap();
  };
  document.addEventListener('keydown', onTapKey);

  function renderChartEditor() {
    const el = $('#cheditor', main); const c = chart(); const bpb = bpbOf();
    if (textMode) {
      el.innerHTML = `<textarea class="ch-text" rows="16" aria-label="Hợp âm dạng chữ">${esc(chartToText(c, bpb))}</textarea>
        <div class="help">Mỗi đoạn mở đầu bằng <b>[Tên]</b>. Hợp âm cách nhau bằng dấu cách; mặc định mỗi hợp âm = 1 ô (${bpb} phách). Ghi <b>Am:2</b> = 2 phách, <b>Am:0.5</b> = nửa phách (chia tới 0.25), <b>%</b> = lặp hợp âm trước 1 ô. <b>L:2</b> = lặng 2 phách, <b>L</b> = lặng 1 ô. <b>[Lấy đà 1] G</b> = ô lấy đà 1 phách. <b>[Solo 8 ô]</b> = đoạn 8 ô không ghi hợp âm. Marker: <b>[Verse 6/8 150bpm]</b> = từ đoạn này đổi sang 6/8, 150 BPM.</div>
        <div class="row-actions"><button class="btn small primary" id="chapply">Áp dụng</button><button class="btn small" id="chcancel">Huỷ</button></div>`;
      $('#chapply', el).onclick = () => { song.chart = textToChart($('textarea', el).value, bpb); textMode = false; $('#chtext', main).textContent = 'Nhập nhanh bằng chữ'; renderChartEditor(); save(); };
      $('#chcancel', el).onclick = () => { textMode = false; $('#chtext', main).textContent = 'Nhập nhanh bằng chữ'; renderChartEditor(); };
      renderPreview(); return;
    }
    const TL = buildTimeline(song); const off = +song.offset || 0;
    const chipHtml = (ch, si, ci, cum, bpb) => `<div class="chip" style="--b:${Math.min(ch.beats, bpb * 2)}" data-si="${si}" data-ci="${ci}">
        <input value="${esc(ch.c)}" data-k="c" aria-label="Hợp âm">
        <div class="ctl"><button data-k="minus" title="Bớt phách">−</button><span><input class="bt" data-k="bt" type="number" step="0.25" min="0.25" value="${ch.beats}" aria-label="Số phách">ph</span><button data-k="plus" title="Thêm phách">+</button><button class="del" data-k="del" title="Xoá">✕</button></div></div>${(cum % bpb === 0) ? '<span class="barline"></span>' : ''}`;
    const chipsOf = (arr, si) => { const bpb = TL.sections[si]?.ts.beats || bpbOf(); let cum = 0; return arr.map((ch, ci) => { cum += ch.beats; return chipHtml(ch, si, ci, cum, bpb); }).join(''); };
    const TS_OPTS = ['2/4', '3/4', '4/4', '5/4', '6/4', '6/8', '7/8', '9/8', '12/8'];
    el.innerHTML = `
      <div class="ch-pick"><b>Ô lấy đà</b><select id="pk" aria-label="Ô lấy đà"><option value="0">Không có</option>${Array.from({ length: bpb * 4 - 1 }, (_, i) => (i + 1) / 4).map(v => `<option value="${v}" ${c.pickup === v ? 'selected' : ''}>${v} phách</option>`).join('')}</select>
        ${c.pickup ? `<input id="pkch" placeholder="Hợp âm trong ô lấy đà (tuỳ chọn)" value="${esc((c.pickupChords || []).map(x => x.c + (x.beats !== c.pickup ? ':' + x.beats : '')).join(' '))}">` : ''}</div>
      <div class="secs">${(c.sections || []).map((s, si) => {
        const ls = TL.sections[si]; const prev = si ? TL.sections[si - 1] : null;
        const inhTs = prev ? prev.timeSig : `${TL.first.ts.beats}/${TL.first.ts.unit}`, inhBpm = prev ? prev.bpm : (song.bpm || '');
        return `<div class="sec ${s.timeSig || s.bpm ? 'tm' : ''}" data-si="${si}">
          <div class="sec-h"><input list="secnames" value="${esc(s.name)}" data-k="name" placeholder="Tên đoạn">
            <span class="info">Ô <b>${ls.startBar}–${ls.endBar}</b> · ${ls.bars} ô${!TL.noTempo ? ' · vào lúc ' + fmtT(Math.max(0, off + ls.t)) : ''}${ls.oddLast ? ` · <span class="warn">ô cuối ${ls.oddLast}/${ls.ts.unit} (ô lẻ)</span>` : ''}</span>
            <button class="icb" data-k="up" title="Lên">↑</button><button class="icb" data-k="down" title="Xuống">↓</button><button class="icb" data-k="dup" title="Nhân bản đoạn">⧉</button><button class="icb x" data-k="rm" title="Xoá đoạn">✕</button></div>
          <div class="tmrow"><span class="tmlbl">Marker</span>
            <label>Nhịp <select data-k="ts"><option value="">${si ? 'giữ ' + inhTs : 'theo bài (' + inhTs + ')'}</option>${TS_OPTS.map(t => `<option ${s.timeSig === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
            <label>BPM <input type="number" min="20" max="400" step="0.01" data-k="sbpm" value="${s.bpm || ''}" placeholder="${si ? 'giữ ' + inhBpm : 'theo bài ' + inhBpm}"></label>
            ${ls.tempoChange || ls.meterChange ? `<span class="tmchg">Đổi: ${ls.tempoChange ? ls.bpm + ' BPM' : ''}${ls.tempoChange && ls.meterChange ? ' · ' : ''}${ls.meterChange ? ls.timeSig : ''}</span>` : ''}</div>
          <div class="chips">${chipsOf(s.chords || [], si)}</div>
          <div class="add-chords"><input data-k="add" placeholder="Gõ hợp âm rồi Enter — VD: C G Am F  ·  Am:2 G:2  ·  %">
            ${(s.chords || []).length ? '' : `<input class="nb" type="number" min="0" data-k="bars" value="${s.bars || ''}" placeholder="Số ô" title="Đoạn không ghi hợp âm: số ô">`}</div>
        </div>`;
      }).join('')}</div>
      <datalist id="secnames">${SECTION_NAMES.map(n => `<option value="${n}">`).join('')}</datalist>
      <div class="quick-secs"><span class="help" style="margin:0 6px 0 0">Thêm đoạn:</span>${SECTION_NAMES.slice(0, 8).map(n => `<button class="btn tiny" data-addsec="${n}">+ ${n}</button>`).join('')}</div>
      <div class="help">Thêm hợp âm: mặc định <b>1 hợp âm = 1 ô</b> theo nhịp của đoạn; chỉnh bằng −/+ hoặc gõ số phách (bước 0.25). Vạch xanh đậm = vạch nhịp.<br><b>Marker</b>: đoạn nào đổi nhịp/tempo thì chọn ở dòng Marker của đoạn đó — áp dụng từ đoạn đó trở đi. BPM luôn tính theo nốt đen như Logic Pro (6/8 ở 80 BPM = ♩. 53.3, 2 phách mạnh trùng click 2/4 ở 53.3).</div>`;
    renderPreview();
  }
  const ce = $('#cheditor', main);
  ce.addEventListener('change', (e) => {
    const c = chart(); const bpb = bpbOf();
    if (e.target.id === 'pk') { c.pickup = +e.target.value; if (!c.pickup) c.pickupChords = []; renderChartEditor(); save(); return; }
    if (e.target.id === 'pkch') { c.pickupChords = parseChordTokens(e.target.value, c.pickup); renderChartEditor(); save(); return; }
    const sec = e.target.closest('.sec'); if (!sec) return; const s = c.sections[+sec.dataset.si];
    const k = e.target.dataset.k;
    if (k === 'name') { s.name = e.target.value; renderPreview(); save(); }
    if (k === 'bars') { s.bars = +e.target.value || 0; renderChartEditor(); save(); }
    if (k === 'ts') { if (e.target.value) s.timeSig = e.target.value; else delete s.timeSig; renderChartEditor(); save(); }
    if (k === 'sbpm') { const v = +e.target.value; if (v > 0) s.bpm = v; else delete s.bpm; renderChartEditor(); save(); }
    if (k === 'bt') { const chip = e.target.closest('.chip'); const v = Math.round(parseFloat(String(e.target.value).replace(',', '.')) * 4) / 4; s.chords[+chip.dataset.ci].beats = v >= 0.25 ? v : 0.25; renderChartEditor(); save(); }
    if (k === 'c') { const chip = e.target.closest('.chip'); const ch = s.chords[+chip.dataset.ci]; if (e.target.value.trim()) ch.c = e.target.value.trim(); else s.chords.splice(+chip.dataset.ci, 1); renderChartEditor(); save(); }
  });
  ce.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (e.target.dataset.k === 'add') {
      e.preventDefault();
      const sec = e.target.closest('.sec'); const s = chart().sections[+sec.dataset.si];
      s.chords = s.chords || []; s.chords.push(...parseChordTokens(e.target.value, buildTimeline(song).sections[+sec.dataset.si]?.ts.beats || bpbOf(), s.chords[s.chords.length - 1]));
      e.target.value = ''; renderChartEditor(); save();
      $(`.sec[data-si="${sec.dataset.si}"] input[data-k="add"]`, ce)?.focus();
    } else if (e.target.dataset.k === 'c' || e.target.dataset.k === 'name' || e.target.id === 'pkch') e.target.blur();
  });
  ce.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const c = chart();
    if (b.dataset.addsec) { c.sections.push({ name: b.dataset.addsec, bars: 0, chords: [] }); renderChartEditor(); save(); $$('.sec input[data-k="add"]', ce).pop()?.focus(); return; }
    const sec = b.closest('.sec'); if (!sec) return; const si = +sec.dataset.si; const s = c.sections[si];
    const k = b.dataset.k; const chip = b.closest('.chip'); const ci = chip ? +chip.dataset.ci : -1;
    if (k === 'up' && si > 0) [c.sections[si - 1], c.sections[si]] = [c.sections[si], c.sections[si - 1]];
    if (k === 'down' && si < c.sections.length - 1) [c.sections[si + 1], c.sections[si]] = [c.sections[si], c.sections[si + 1]];
    if (k === 'dup') c.sections.splice(si + 1, 0, JSON.parse(JSON.stringify(s)));
    if (k === 'rm') { if ((s.chords || []).length && !confirm(`Xoá đoạn "${s.name}"?`)) return; c.sections.splice(si, 1); }
    if (k === 'minus') { const b = s.chords[ci].beats; s.chords[ci].beats = Math.max(0.25, b - (b > 1 ? 1 : 0.25)); }
    if (k === 'plus') { const b = s.chords[ci].beats; s.chords[ci].beats = b < 1 ? b + 0.25 : b + 1; }
    if (k === 'del') s.chords.splice(ci, 1);
    renderChartEditor(); save();
  });
  $('#chtext', main).onclick = () => { // in text mode the same button applies the text (never silently drops what was typed)
    if (textMode) { const ta = $('#cheditor textarea', main); if (ta) { song.chart = textToChart(ta.value, bpbOf()); save(); } textMode = false; }
    else textMode = true;
    $('#chtext', main).textContent = textMode ? '✓ Áp dụng chữ' : 'Nhập nhanh bằng chữ';
    renderChartEditor();
  };
  $('#chpdf', main).onclick = () => {
    const tmp = document.createElement('div'); renderChart(tmp, song, { header: true });
    const w = window.open('', '_blank'); w.document.write(chartPrintHtml(song, tmp.innerHTML)); w.document.close();
  };
  renderChartEditor();

  /* ----- sheets & scores ----- */
  const renderSheetsList = () => {
    $('#sheets').innerHTML = song.sheets.map((sh, i) => `<div class="sheet">
      <div class="thumb">${sh.type === 'pdf' ? 'PDF' : sh.type === 'score' ? `🎼<br>${esc(sh.title || 'Bản nhạc')}` : `<img src="/content/${sh.file}" alt="">`}</div>
      <div class="bar"><button class="btn tiny" data-mv="-1" data-i="${i}" aria-label="Lên trước">◀</button>${sh.type === 'score' ? `<button class="btn tiny blue" data-edit="${i}">Sửa</button>` : `<a class="btn tiny" href="/content/${sh.file}" target="_blank">Mở</a>`}<button class="btn tiny" data-mv="1" data-i="${i}" aria-label="Ra sau">▶</button><button class="btn tiny danger" data-del="${i}" aria-label="Xoá sheet">✕</button></div></div>`).join('');
  };
  renderSheetsList();
  async function editScore(idx, preset) {
    const entry = idx == null ? null : song.sheets[idx];
    let score = preset || null;
    if (entry) score = await (await fetch('/content/' + entry.file + '?t=' + Date.now())).json();
    const fname = entry ? entry.file.split('/').pop().replace(/\.json$/, '') : 'score-' + Date.now().toString(36);
    openScoreEditor({ song, score, toast, onSave: async (sc) => {
      const r = await fetch('/api/upload?' + new URLSearchParams({ song: song.id, kind: 'score', name: fname, filename: fname + '.json' }), { method: 'PUT', body: JSON.stringify(sc) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status);
      const ex = song.sheets.find(x => x.file === j.file);
      if (ex) ex.title = sc.title; else song.sheets.push({ file: j.file, type: 'score', title: sc.title });
      await save(true); renderSheetsList();
    } });
  }
  $('#newscore', main).onclick = () => editScore(null);
  // chord chart → lead sheet (slashes + chord symbols in the chart's rhythm), opened in the score editor to refine
  $('#chscore', main).onclick = async () => {
    const n = prompt('Số ô đếm vào ở đầu sheet (0 = không có):', String(song.countIn || 0)); if (n == null) return;
    let sc; try { sc = SC.chartToScore(song, { countIn: Math.max(0, Math.min(16, Math.round(+n || 0))) }); } catch (e) { toast(e.message, 5000); return; }
    await editScore(null, sc);
  };
  $('#sheets').onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.edit) return editScore(+b.dataset.edit);
    if (b.dataset.mv) { const i = +b.dataset.i, j = i + +b.dataset.mv; if (j < 0 || j >= song.sheets.length) return; [song.sheets[i], song.sheets[j]] = [song.sheets[j], song.sheets[i]]; }
    if (b.dataset.del) { if (!confirm('Xoá sheet này?')) return; const [sh] = song.sheets.splice(+b.dataset.del, 1); await fetch('/api/delete-file', { method: 'POST', body: JSON.stringify({ file: sh.file }) }); }
    renderSheetsList(); save();
  };
  const addSheets = async (files) => {
    for (const f of files) {
      toast('Đang tải lên ' + f.name);
      try { const r = await upload(f, { song: song.id, kind: 'sheet' }); song.sheets.push({ file: r.file, type: r.type }); renderSheetsList(); }
      catch (e) { toast('Lỗi: ' + e.message); }
    }
    await save(true); renderSheetsList(); toast('Đã thêm sheet');
  };
  dropzone($('#sheetdrop'), addSheets);

  /* ----- Backing + Count (original files, kept on this Mac) ----- */
  const TRK = [['backing', 'Backing track', '#2563EB', 'Bản mix ra FOH'], ['count', 'Count (tuỳ chọn)', '#E5484D', 'Không bắt buộc — app tự đọc Count từ chord chart']];
  let mediaHere = {};
  const trkLine = (t) => [t.fmt?.split(' · ')[0], t.bits ? t.bits + '-bit' : '', t.sr ? (t.sr / 1000) + ' kHz' : '', t.ch ? (t.ch === 1 ? 'mono' : t.ch === 2 ? 'stereo' : t.ch + ' kênh') : '', t.dur ? fmtT(t.dur) : '', t.size ? fmtMB(t.size) : ''].filter(Boolean).join(' · ');
  const renderTracks = () => {
    const tr = song.tracks || {};
    $('#tracks').innerHTML = TRK.map(([k, label, color, sub]) => {
      const t = tr[k]; const missing = t && mediaHere[song.id + '/' + k] === 0;
      return `<div class="slot ${t ? '' : 'empty'}" style="--c:${color}" data-k="${k}">
        <div class="head"><b>${label}</b><button class="btn tiny" data-pick>${t ? 'Thay' : 'Chọn file'}</button>${t ? '<button class="btn tiny danger" data-rm aria-label="Xoá file">✕</button>' : ''}</div>
        ${t ? `<div class="meta"><b style="color:var(--tx)">${esc(t.name)}</b><br>${esc(trkLine(t))}${missing ? '<br><span style="color:var(--bad);font-weight:700">Không có file trên máy này — hãy chọn lại</span>' : ''}</div>` : `<div class="meta">${sub}. Kéo thả WAV / AIFF / FLAC vào ô này</div>`}
        <div class="progress" hidden><i></i></div>
        <input type="file" accept=".wav,.aif,.aiff,.flac,.caf,.m4a,.mp3,audio/*" hidden></div>`;
    }).join('');
    $$('#tracks .slot').forEach(el => {
      const k = el.dataset.k; const input = $('input[type=file]', el);
      $('[data-pick]', el).onclick = () => input.click();
      input.onchange = () => input.files[0] && uploadTrack(k, input.files[0], el);
      $('[data-rm]', el)?.addEventListener('click', async () => {
        if (!confirm('Xoá ' + (k === 'backing' ? 'backing track' : 'count') + ' của bài này?')) return;
        const t = song.tracks[k]; delete song.tracks[k]; if (!Object.keys(song.tracks).length) delete song.tracks;
        await fetch('/api/delete-file', { method: 'POST', body: JSON.stringify({ file: `media/${song.id}/${t.file}` }) });
        song.updatedAt = new Date().toISOString(); await save(true); renderTracks(); checkTracks(); buildMixer();
      });
      el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('over'); });
      el.addEventListener('dragleave', () => el.classList.remove('over'));
      el.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); el.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) uploadTrack(k, f, el); });
    });
  };
  async function uploadTrack(k, file, el) {
    const pr = el && $('.progress', el); if (pr) pr.hidden = false;
    try {
      const r = await upload(file, { song: song.id, kind: k }, (f) => { if (pr) $('i', pr).style.width = Math.round(f * 100) + '%'; });
      song.tracks = { ...(song.tracks || {}), [k]: r.track };
      mediaHere[song.id + '/' + k] = r.track.size;
      song.updatedAt = new Date().toISOString();
      if (r.note) toast(r.note, 5000);
      await save(true);
    } catch (e) { toast('Lỗi tải ' + file.name + ': ' + e.message, 6000); }
    renderTracks(); checkTracks(); buildMixer();
  }
  // does the audio line up with the chord chart / with each other?
  function checkTracks() {
    const box = $('#trkcheck', main); if (!box) return;
    const tr = song.tracks || {}; const b = tr.backing, c = tr.count; const out = [];
    const add = (lvl, msg) => out.push(`<div class="chk ${lvl}">${msg}</div>`);
    if (b?.dur) {
      const tl = buildTimeline(song);
      if (!tl.noTempo && tl.bars.length) {
        const off = +song.offset || 0, endAt = off + tl.end, last = tl.bars[tl.bars.length - 1];
        const barDur = last.full * last.beatDur; const d = b.dur - endAt;
        if (d < -0.02) add('bad', `Backing <b>ngắn hơn chart ${fmtS(-d)}</b> (≈ ${(-d / barDur).toFixed(1)} ô). Chart hết ở ${fmtT(endAt)} (ô ${last.n}), file hết ở ${fmtT(b.dur)} — kiểm tra số ô hoặc "Ô 1 bắt đầu lúc".`);
        else if (d > barDur * 4) add('warn', `Backing dài hơn chart ${fmtS(d)} (≈ ${(d / barDur).toFixed(1)} ô sau ô cuối). Nếu không phải đuôi ngân thì chart đang thiếu ô.`);
        else add('ok', `Backing khớp chart: hết chart ở ${fmtT(endAt)} (ô ${last.n}), file dài thêm ${fmtS(Math.max(0, d))} đuôi.`);
      } else add('warn', 'Chưa có chart theo ô nhịp + BPM nên chưa kiểm tra được độ dài.');
      if (['MP3', 'M4A', 'AAC'].some(x => (b.fmt || '').toUpperCase().startsWith(x))) add('warn', 'Backing là file nén — nên dùng WAV 24-bit để chất lượng cao nhất.');
    }
    if (b && c) {
      if (b.sr && c.sr && b.sr !== c.sr) add('bad', `Backing ${b.sr} Hz nhưng Count ${c.sr} Hz — hãy xuất cùng sample rate.`);
      if (Math.abs((b.dur || 0) - (c.dur || 0)) > 0.05) add('warn', `Count ${c.dur > b.dur ? 'dài' : 'ngắn'} hơn backing ${fmtS(Math.abs(c.dur - b.dur))}. Hai file phải xuất từ cùng điểm bắt đầu để khớp nhau.`);
      else add('ok', 'Count và Backing cùng độ dài.');
    }
    if (b?.sr) { const sr = getCtx().sampleRate; if (sr !== b.sr) add('warn', `Âm thanh trên máy đang chạy ${sr} Hz, file ${b.sr} Hz → sẽ bị đổi tần số mẫu khi phát. Đặt card về ${b.sr} Hz trong Audio MIDI Setup rồi tải lại trang.`); }
    { const pr = prerollDur(song); if (pr) add('ok', `Click trước intro ${song.preroll} ô = ${fmtS(pr)} → "Ô 1 bắt đầu lúc" ${song.offset}s${song.offset - pr > 0.0005 ? ` (gồm ${fmtS(song.offset - pr)} im lặng đầu file)` : ''}. Khi diễn: phát từ đầu file, thành viên thấy đếm ngược ${song.preroll} ô.`); }
    if (b && !c) add('ok', song.chart?.sections?.length ? 'Count do app lo: tự đọc tên đoạn + đếm và phát click ra cổng in-ear, theo chord chart.' : 'Thêm chord chart (chia đoạn) để app tự đọc Count; hiện chỉ có click.');
    box.innerHTML = out.length ? `<div class="chks">${out.join('')}</div>` : '';
  }
  function fmtS(x) { return x < 10 ? x.toFixed(2) + ' s' : fmtT(x); }
  const renderLegacy = () => {
    const el = $('#legacystems', main); if (!el) return;
    el.innerHTML = song.stems?.length ? `<div class="chk info">Bài còn ${song.stems.length} stems cũ (đang gửi xuống máy thành viên để tập). <button class="btn tiny danger" id="rmstems">Xoá stems cũ</button></div>` : '';
    $('#rmstems', el)?.addEventListener('click', async () => {
      if (!confirm('Xoá ' + song.stems.length + ' stems cũ? Thành viên sẽ không còn tập với stems của bài này.')) return;
      for (const st of song.stems.splice(0)) await fetch('/api/delete-file', { method: 'POST', body: JSON.stringify({ file: st.file }) });
      song.updatedAt = new Date().toISOString(); await save(true); renderLegacy(); buildMixer();
    });
  };
  renderTracks(); checkTracks(); renderLegacy();
  /* ----- spoken Count generated from the chord chart ----- */
  let cgRes = null, cgAudio = null;
  const cgName = (ext) => `${song.title || song.id} - Count.${ext}`.replace(/[\\/:*?"<>|]/g, '-');
  const dl = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000); };
  async function mp3Of(res) {
    if (!window.lamejs) await new Promise((ok, no) => { const sc = document.createElement('script'); sc.src = '/app/vendor/lame.min.js'; sc.onload = ok; sc.onerror = no; document.head.appendChild(sc); });
    const enc = new lamejs.Mp3Encoder(1, res.sampleRate, 192); const d = res.samples; const parts = []; const N = 1152;
    const i16 = new Int16Array(d.length); for (let i = 0; i < d.length; i++) i16[i] = Math.max(-32768, Math.min(32767, Math.round(d[i] * 32767)));
    for (let i = 0; i < i16.length; i += N) { const b = enc.encodeBuffer(i16.subarray(i, i + N)); if (b.length) parts.push(new Uint8Array(b)); }
    const e = enc.flush(); if (e.length) parts.push(new Uint8Array(e));
    return new Blob(parts, { type: 'audio/mpeg' });
  }
  $('#cg-make', main).onclick = async (e) => {
    const out = $('#cg-out', main); e.target.disabled = true; e.target.textContent = 'Đang tạo…';
    try {
      cgRes = await CG.renderSongCount(song, { countBars: +$('#cg-bars', main).value, halfBar: $('#cg-half', main).checked, length: song.tracks?.backing?.dur || 0 });
      out.innerHTML = `<table class="cg-tab"><tr><th>Ô</th><th>Đoạn</th><th>Đọc là</th><th>Kiểu</th><th></th></tr>${cgRes.rows.map(r => `<tr class="${r.note ? 'w' : ''}"><td>${r.bar}</td><td>${esc(r.name)}</td><td><select class="cg-say" data-si="${r.si}" title="Đọc là"><option value="">${r.words.length && !(song.chart.sections[r.si] || {}).say ? 'Tự động: ' + esc(r.words.join(' ')) : (song.chart.sections[r.si] || {}).say ? 'Tự động' : '— chọn —'}</option>${CG.CUE_LIST.map(n => `<option ${(song.chart.sections[r.si] || {}).say === n ? 'selected' : ''}>${n}</option>`).join('')}</select></td><td>${r.countin ? 'count-in “1 . 2 .”' : 'đếm 1 ô'}</td><td>${esc(r.note)}</td></tr>`).join('')}</table>
        ${cgRes.before ? `<div class="chk warn">Tên đoạn đầu nằm ${cgRes.before.toFixed(2)}s trước đầu file (1 phách trước ô click) nên file xuất không chứa chữ này. Khi phát trong app thì app tự đọc đủ và chờ đúng 1 phách.</div>` : ''}<div class="help">File ${fmtT(cgRes.duration)} · WAV 24-bit 48 kHz mono${song.tracks?.backing ? ' · dài bằng backing' : ''}. Ô 1 của chart rơi đúng ${song.offset || 0}s trong file.</div>
        <div class="row-actions"><button class="btn small" data-cg="play">▶ Nghe thử</button><button class="btn small primary" data-cg="use">Dùng làm track Count</button><button class="btn small" data-cg="wav">WAV</button><button class="btn small" data-cg="mp3">MP3</button></div>`;
    } catch (err) { out.innerHTML = `<div class="chk bad">${esc(err.message)}</div>`; cgRes = null; }
    e.target.disabled = false; e.target.textContent = 'Tạo lại';
  };
  $('#cg-out', main).onchange = (e) => {
    const sel = e.target.closest('.cg-say'); if (!sel) return; const sec = song.chart.sections[+sel.dataset.si]; if (!sec) return;
    if (sel.value) sec.say = sel.value; else delete sec.say;
    save(); $('#cg-make', main).click(); adminCount?.setSong(song);
  };
  $('#cg-out', main).onclick = async (e) => {
    const b = e.target.closest('[data-cg]'); if (!b || !cgRes) return; const a = b.dataset.cg;
    if (a === 'play') {
      if (cgAudio) { cgAudio.stop(); cgAudio = null; b.textContent = '▶ Nghe thử'; return; }
      const c = unlockAudio(); const buf = c.createBuffer(1, cgRes.samples.length, cgRes.sampleRate); buf.copyToChannel(cgRes.samples, 0);
      const src = c.createBufferSource(); src.buffer = buf; src.connect(c.destination); src.start(); cgAudio = src; b.textContent = '■ Dừng'; src.onended = () => { if (cgAudio === src) { cgAudio = null; b.textContent = '▶ Nghe thử'; } };
    }
    if (a === 'wav') dl(CG.wav24(cgRes.samples, cgRes.sampleRate), cgName('wav'));
    if (a === 'mp3') { b.disabled = true; b.textContent = 'Đang nén…'; try { dl(await mp3Of(cgRes), cgName('mp3')); } catch (err) { toast('Không tạo được MP3: ' + err.message); } b.disabled = false; b.textContent = 'MP3'; }
    if (a === 'use') {
      if (song.tracks?.count && !confirm('Thay track Count hiện tại bằng Count vừa tạo?')) return;
      const file = new File([CG.wav24(cgRes.samples, cgRes.sampleRate)], cgName('wav'), { type: 'audio/wav' });
      await uploadTrack('count', file, $('#tracks .slot[data-k="count"]', main)); toast('Đã gắn Count vào bài ✓');
    }
  };
  fetch('/api/media-check').then(r => r.json()).then(j => { mediaHere = j.files || {}; renderTracks(); }).catch(() => {});
  renderOutputPanel($('#aoutpanel', main), { tracks: song.tracks });

  /* ----- mixer ----- */
  function buildMixer() {
    disposeMixer();
    const box = $('#mixer', main); if (!box) return;
    const tr = song.tracks || {};
    const defs = tr.backing ? ['backing', 'count'].filter(k => tr[k]).map(k => ({ name: k, label: k === 'backing' ? 'Backing' : 'Count', file: `media/${song.id}/${tr[k].file}?v=${tr[k].v || ''}` })) : (song.stems || []);
    if (!defs.length) { box.innerHTML = '<div class="help">Chưa có backing track.</div>'; return; }
    box.innerHTML = `<button class="btn small blue" id="mxload">▶ Nạp ${tr.backing ? (tr.count ? 'Backing + Count' : 'Backing') : defs.length + ' stems cũ'}</button>`;
    $('#mxload', box).onclick = async () => {
      box.innerHTML = '<div class="help">Đang đọc file gốc…</div>';
      unlockAudio(); checkTracks();
      const p = adminPlayer = new StemPlayer();
      p.setSongInfo(song); p.clickVol = 0.8; p.leadIn = countFor(song)?.leadIn || 0;
      await p.load(defs, (f) => f.startsWith('media/') ? fetch('/' + f).then(r => r.ok ? r.arrayBuffer() : null) : fetch('/content/' + f + '?v=' + (lib.files[f]?.hash || '')).then(r => r.ok ? r.arrayBuffer() : null));
      if (adminCount) { for (const st of p.stems.filter(x => x.name === 'count')) st.mute = true; p.applyGains?.(); } // the app's own Count replaces an uploaded Count file
      if (p !== adminPlayer) return;
      box.innerHTML = `<div class="mixer">
        <div class="mx-top"><button class="mx-play" id="mxplay">▶</button><span class="time" id="mxtime">0:00 / ${fmtT(p.duration)}</span>
          <input type="range" id="mxseek" min="0" max="${p.duration}" step="0.01" value="0">
          <button class="btn tiny" id="mxclick">Click ${song.bpm || ''}</button>
          <span class="help" id="mxbar"></span></div>
        <div class="nudge">Căn click với nhạc — Ô 1 bắt đầu lúc: <input type="number" step="0.001" id="mxoff" value="${song.offset || 0}">giây
          <button class="btn tiny" data-nd="-0.05">−50ms</button><button class="btn tiny" data-nd="-0.01">−10ms</button><button class="btn tiny" data-nd="0.01">+10ms</button><button class="btn tiny" data-nd="0.05">+50ms</button>
          <button class="btn tiny blue" id="mxsetoff" title="Dừng nhạc đúng phách 1 của ô 1 rồi bấm">Đặt = vị trí hiện tại</button></div>
        <div class="mx-rows">${p.stems.map((s, i) => `<div class="mx-row" style="--c:${slotColor(s.name)}" data-i="${i}"><b>${esc(s.label)}</b><button class="ms m">M</button><button class="ms s">S</button><input type="range" min="0" max="1.5" step="0.01" value="1"></div>`).join('')}</div>
        <div class="help">Bấm vào ô nhịp trong khung xem trước chord chart để tua tới đó. Thanh xanh chạy theo audio — dùng để kiểm tra "Ô 1 bắt đầu lúc".</div></div>`;
      const refresh = () => { const anySolo = p.stems.some(s => s.solo); $$('.mx-row', box).forEach(r => { const s = p.stems[+r.dataset.i]; $('.m', r).classList.toggle('on', s.mute); $('.s', r).classList.toggle('on', s.solo); r.classList.toggle('dim', s.mute || (anySolo && !s.solo)); }); $('#mxclick', box).classList.toggle('on', p.clickOn); };
      $('.mx-rows', box).addEventListener('click', (e) => { const b = e.target.closest('.ms'); if (!b) return; const s = p.stems[+b.closest('.mx-row').dataset.i]; if (b.classList.contains('m')) s.mute = !s.mute; else s.solo = !s.solo; p.applyGains(); refresh(); });
      $('.mx-rows', box).addEventListener('input', (e) => { const s = p.stems[+e.target.closest('.mx-row').dataset.i]; s.vol = +e.target.value; p.applyGains(); });
      $('#mxplay', box).onclick = () => { unlockAudio(); if (adminMm) amStop(); p.toggle(); };
      $('#mxclick', box).onclick = () => { p.clickOn = !p.clickOn; refresh(); };
      let seeking = false;
      $('#mxseek', box).addEventListener('input', () => { seeking = true; });
      $('#mxseek', box).addEventListener('change', (e) => { p.seek(+e.target.value); seeking = false; });
      const setOff = (v) => { song.offset = Math.round(Math.max(0, v) * 1000) / 1000; $('#mxoff', box).value = song.offset; const fi = $('[data-f="offset"]', main); if (fi) fi.value = song.offset; p.setSongInfo(song); if (p.playing) p.seek(p.currentPos()); renderChartEditor(); save(); };
      $('#mxoff', box).addEventListener('change', (e) => setOff(+e.target.value));
      $$('[data-nd]', box).forEach(b => b.onclick = () => setOff((song.offset || 0) + +b.dataset.nd));
      $('#mxsetoff', box).onclick = () => setOff(p.currentPos());
      refresh();
      const frame = () => {
        mixRaf = requestAnimationFrame(frame);
        if (p !== adminPlayer) return;
        const pos = p.currentPos();
        $('#mxplay', box).textContent = p.playing ? '❚❚' : '▶';
        $('#mxtime', box).textContent = `${fmtT(pos)} / ${fmtT(p.duration)}`;
        if (!seeking) $('#mxseek', box).value = pos;
        const tlx = buildTimeline(song); const t = pos - (+song.offset || 0);
        { const cv = p.playing ? countFor(song) : adminCount; cv?.tick(p.isCountingIn() ? p.startPos + (p.ctx.currentTime - p.startCtx) - (+song.offset || 0) : t, p.rate || 1, p.playing); }
        if (!tlx.noTempo) { const b = barAt(tlx, t); $('#mxbar', box).textContent = b.pickup ? 'Lấy đà' : `Ô ${b.n} · phách ${Math.floor((t - b.t) / b.beatDur) + 1} · ${b.bpm} BPM ${b.full}/${b.unit}`; }
        preview?.setTime(p.playing || pos > 0 ? t : null);
      };
      mixRaf = requestAnimationFrame(frame);
    };
  }
  buildMixer();
}

function dropzone(el, onFiles) {
  const input = $('input[type=file]', el);
  el.addEventListener('click', (e) => { if (e.target === el) input.click(); });
  input.onchange = () => { onFiles([...input.files]); input.value = ''; };
  el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('over'); onFiles([...e.dataTransfer.files]); });
}

/* ---------- setlist editor ---------- */
function setlistEditor(sl) {
  if (!sl) return;
  disposeMixer();
  const main = freshMain();
  main.innerHTML = `
    <h2>${esc(sl.name)}</h2>
    <div class="grid">
      <label class="c3">Tên buổi diễn<input data-f="name" value="${esc(sl.name)}"></label>
      <label class="c1">Ngày<input data-f="date" type="date" value="${esc(sl.date)}"></label>
      <label class="c1">Giờ<input data-f="time" type="time" value="${esc(sl.time)}"></label>
      <label class="c1">&nbsp;<button class="btn" id="dup" type="button">Nhân bản</button></label>
      <label class="c3">Địa điểm<input data-f="venue" value="${esc(sl.venue)}"></label>
      <label class="c3">Ghi chú chung<textarea data-f="notes" rows="2">${esc(sl.notes)}</textarea></label>
    </div>
    <div class="row-actions"><button class="btn danger" id="delsl">Xoá setlist</button><span class="saved"></span></div>
    <div class="sl-wrap">
      <div>
        <h3>Thứ tự diễn</h3>
        <div class="total" id="total"></div>
        <div class="items" id="items"></div>
        <div class="row-actions"><button class="btn small" id="addbrk">+ Thêm đoạn nghỉ</button></div>
        <div class="help">Kéo ⋮⋮ để sắp xếp. "Key" để trống = dùng key gốc của bài. Ghi chú hiện to trên màn hình thành viên khi diễn.</div>
      </div>
      <div class="picker"><input id="pf" placeholder="Tìm bài để thêm…"><div id="plist" style="margin-top:8px"></div></div>
    </div>`;
  const onSl = (e) => {
    const f = e.target.dataset.f;
    if (f) { sl[f] = e.target.value; if (f === 'name') $('h2', main).textContent = sl.name; save(); return; }
    const it = e.target.closest('.it'); if (it && e.target.dataset.k) {
      const item = sl.items[+it.dataset.i]; const k = e.target.dataset.k;
      if (k === 'click') item.click = e.target.checked;
      else if (k === 'bars' || k === 'bpm') { const v = +e.target.value; if (v > 0) item[k] = v; else if (k === 'bpm') delete item.bpm; else item.bars = 0; }
      else if (k === 'timeSig') { if (e.target.value) item.timeSig = e.target.value; else delete item.timeSig; }
      else item[k] = e.target.value;
      save();
      if (e.type === 'change' && k !== 'label' && k !== 'note' && k !== 'key') renderItems();
    }
  };
  main.addEventListener('input', onSl); main.addEventListener('change', onSl);
  $('#delsl').onclick = async () => { if (!confirm('Xoá setlist này?')) return; lib.setlists = lib.setlists.filter(x => x !== sl); await save(true); sel = null; renderList(); main.innerHTML = '<div class="placeholder">Đã xoá.</div>'; };
  $('#dup').onclick = async () => {
    const name = prompt('Tên setlist mới?', sl.name + ' (copy)'); if (!name) return;
    const { id } = await (await fetch('/api/new-id?kind=setlist&title=' + encodeURIComponent(name))).json();
    lib.setlists.push({ ...structuredClone(sl), id, name }); await save(true); open('setlist', id);
  };
  $('#addbrk').onclick = () => { sl.items.push({ type: 'break', label: '', bars: 4, click: true }); renderItems(); save(); };

  let dragFrom = null;
  function renderItems() {
    let n = 0; let total = 0; const byId = new Map(lib.songs.map(x => [x.id, x]));
    $('#items').innerHTML = sl.items.map((it, i) => {
      if (it.type === 'break') {
        const nxIt = sl.items.slice(i + 1).find(x => x.type !== 'break'); const nx = nxIt && byId.get(nxIt.songId);
        const bs = breakSong(it, nx); const bdur = +it.bars > 0 ? buildTimeline(bs).end : 0; total += bdur;
        return `<div class="it brk" draggable="true" data-i="${i}"><span class="handle">⋮⋮</span><span class="n">⏸</span>
          <div class="brkf"><input data-k="label" value="${esc(it.label)}" placeholder="Tên đoạn nghỉ (VD: Chuyển bài, MC nói)">
            <label>Số ô <input type="number" min="0" step="1" data-k="bars" value="${it.bars || 0}" title="0 = nghỉ tự do (không đếm, không chạy liền)"></label>
            <label>Nhịp <select data-k="timeSig"><option value="">theo bài sau (${esc(bs.timeSig)})</option>${['2/4', '3/4', '4/4', '6/8', '7/8', '12/8'].map(t => `<option ${it.timeSig === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
            <label>BPM <input type="number" min="20" max="400" data-k="bpm" value="${it.bpm || ''}" placeholder="${bs.bpm}"></label>
            <label class="ck"><input type="checkbox" data-k="click" ${it.click !== false ? 'checked' : ''}> Click</label>
            <span class="bdur">${+it.bars > 0 ? fmtDurS(bdur) : 'tự do'}</span></div>
          <button class="x" data-rm="${i}" aria-label="Bỏ khỏi setlist">×</button></div>`;
      }
      const s = byId.get(it.songId); const est = songEstimateCached(s); total += est.sec;
      const tm = s ? tempoMarkersCached(s) : [];
      return `<div class="it" draggable="true" data-i="${i}"><span class="handle">⋮⋮</span><span class="n">${++n}</span>
        <b>${esc(s?.title || '(bài đã xoá)')}<small>${esc(s?.key || '?')} · ${tm.map((x, k) => (k ? `ô ${x.bar}: ` : '') + x.bpm + ' ' + x.timeSig).join(' → ') || '? BPM'} · <span title="${esc(durSrcLabel(est.src))}">${est.src === 'chart' ? '≈ ' : ''}${fmtDurS(est.sec)}</span></small></b>
        <input data-k="key" value="${esc(it.key)}" placeholder="${esc(s?.key || 'Key')}" title="Transpose cho buổi này">
        <input data-k="note" value="${esc(it.note)}" placeholder="Ghi chú (VD: nối liền bài sau)">
        <button class="x" data-rm="${i}" aria-label="Bỏ khỏi setlist">×</button></div>`;
    }).join('') || '<div class="placeholder">Bấm bài bên phải để thêm vào setlist</div>';
    $('#total').innerHTML = `<b>${n}</b> bài · tổng thời lượng (gồm đoạn nghỉ có đếm ô) <b>${fmtDurS(total)}</b>`;
    $$('#items .it').forEach(el => {
      el.addEventListener('dragstart', () => { dragFrom = +el.dataset.i; el.classList.add('dragging'); });
      el.addEventListener('dragend', () => el.classList.remove('dragging'));
      el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('over'); });
      el.addEventListener('dragleave', () => el.classList.remove('over'));
      el.addEventListener('drop', (e) => { e.preventDefault(); const to = +el.dataset.i; if (dragFrom == null || to === dragFrom) return; const [m] = sl.items.splice(dragFrom, 1); sl.items.splice(to, 0, m); dragFrom = null; renderItems(); save(); });
    });
  }
  $('#items').addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (b) { sl.items.splice(+b.dataset.rm, 1); renderItems(); save(); } });
  const renderPicker = () => {
    const f = $('#pf').value; const inSl = new Set(sl.items.map(i => i.songId));
    chunked($('#plist'), findSongs(f), (s) => { const e = songEstimateCached(s); return `<div class="p" data-id="${esc(s.id)}"><span>${esc(s.title)}</span><small>${esc(s.key)} · ${s.bpm || ''}${e.sec ? ' · ' + fmtT(e.sec) : ''}${inSl.has(s.id) ? ' ✓' : ''}</small></div>`; }, { key: 'pick|' + f });
  };
  { let pt = 0; $('#pf').oninput = () => { clearTimeout(pt); pt = setTimeout(renderPicker, 100); }; }
  $('#plist').onclick = (e) => { const p = e.target.closest('.p'); if (!p) return; sl.items.push({ songId: p.dataset.id, key: '', note: '' }); renderItems(); renderPicker(); save(); };
  renderItems(); renderPicker();
}

/* ---------- publish ---------- */
$('#publish').onclick = async () => {
  if (!confirm('Publish thư viện hiện tại cho cả band? (git commit + push)')) return;
  await save(true);
  const dlg = $('#pubdlg'); $('#publog').textContent = 'Đang publish…'; dlg.showModal();
  const r = await (await fetch('/api/publish', { method: 'POST', body: JSON.stringify({}) })).json();
  $('#publog').textContent = (r.ok ? '✅ Đã đẩy lên. GitHub Pages sẽ cập nhật sau ~1 phút; thành viên mở app khi có mạng sẽ tự tải bản mới.\n\n' : '⚠️ Chưa push được — xem log:\n\n') + r.log.join('\n');
  status();
};

// phones: back from an open song to the list
document.querySelector('.main')?.insertAdjacentHTML('beforebegin', '<button class="mback" id="mback">← Danh sách bài</button>');
$('#mback').onclick = () => { document.body.classList.remove('m-open'); window.scrollTo(0, 0); };
/* ---------- boot ---------- */
const ROLE = (await (await fetch('/api/whoami')).json()).role;
document.body.classList.add('role-' + ROLE);
if (ROLE === 'none') { document.body.innerHTML = '<p style="padding:40px">Cần link mời của Admin.</p>'; throw new Error('no access'); }
lib = await (await fetch('/api/library')).json();
lib.songs ||= []; lib.setlists ||= []; lib.files ||= {};
let seenSeq = lib.seq || ''; delete lib.seq; markSent(lib.songs);
$('#band').value = lib.band || '';
$('#liveurl').value = lib.live?.url || '';
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
if (!lib.live?.code && ROLE === 'owner') { lib.live = { ...(lib.live || {}), code: newCode() }; save(); }
$('#livecode').textContent = lib.live?.code || '';
if (ROLE === 'editor') { $('#band').readOnly = true; }
// pick up songs other people created/edited (editors ⇄ owner), without touching the song open on screen
setInterval(async () => {
  if (document.hidden) return;
  try {
    // only the songs changed since the last look (the whole library again only after the server restarted)
    let srv = await (await fetch('/api/library?since=' + seenSeq, { cache: 'no-store' })).json(); let changed = false;
    if (srv.reset) srv = await (await fetch('/api/library', { cache: 'no-store' })).json();
    seenSeq = srv.seq || ''; delete srv.seq;
    const t = (x) => Date.parse(x?.updatedAt || 0) || 0;
    for (const s of srv.songs || []) {
      const i = lib.songs.findIndex(x => x.id === s.id);
      if (i < 0) { lib.songs.push(s); markSent([s]); changed = true; }
      else if (t(s) > t(lib.songs[i]) && !(sel?.kind === 'song' && sel.id === s.id)) { lib.songs[i] = s; markSent([s]); changed = true; }
    }
    for (const id of srv.deleted || []) { const i = lib.songs.findIndex(x => x.id === id); if (i >= 0 && !(sel?.kind === 'song' && sel.id === id)) { lib.songs.splice(i, 1); sentAt.delete(id); changed = true; } }
    if (changed) renderList();
  } catch {}
}, 8000);
// owner: invite link for people who write songs & chords
async function shareUI(action) {
  const box = $('#shareui'); if (!box) return;
  const j = await (await fetch('/api/share', action ? { method: 'POST', body: JSON.stringify({ action }) } : {})).json();
  const links = j.on ? [...(j.tunnel ? [j.tunnel + '/?key=' + j.key] : []), ...j.lan.map(u => u + '?key=' + j.key)] : [];
  box.innerHTML = j.on ? `${links.map((u, i) => `<div class="sharelink"><small>${i === 0 && j.tunnel ? 'Qua internet (mọi nơi)' : 'Cùng Wi-Fi với Mac'}</small><input readonly value="${esc(u)}" aria-label="Link mời"><button class="btn tiny" data-copy="${esc(u)}">Copy</button></div>`).join('') || '<div class="help">Mac chưa có mạng Wi-Fi/LAN.</div>'}
      ${j.tunnelErr ? `<div class="help warn">${esc(j.tunnelErr)}</div>` : ''}
      <div class="row-actions" style="margin-top:6px">${j.tunnel ? '<button class="btn tiny" data-sh="tunnel-stop">Tắt link internet</button>' : `<button class="btn tiny" data-sh="tunnel">Tạo link qua internet</button>`}<button class="btn tiny" data-sh="renew" title="Link cũ hết hiệu lực">Đổi link</button><button class="btn tiny danger" data-sh="off">Tắt chia sẻ</button></div>
      <div class="help">Link internet chỉ chạy khi Mac đang mở Admin.</div>`
    : `<button class="btn tiny blue" data-sh="on">Bật chia sẻ — tạo link mời</button>`;
}
/* ---------- online song inbox (Supabase): members write songs on their phones, you import them ---------- */
let cloud = { url: lib.cloud?.url || '', anon: lib.cloud?.anon || '' }, codes = {}, inbox = [];
const rpc = async (fn, body) => {
  const r = await fetch(`${cloud.url.replace(/\/+$/, '')}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: cloud.anon, Authorization: 'Bearer ' + cloud.anon, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) { let m = ''; try { m = (await r.json()).message; } catch {} throw new Error(m || 'HTTP ' + r.status); }
  return r.status === 204 ? null : r.json();
};
const rndCode = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
const pending = () => inbox.filter(x => !x.imported_at || Date.parse(x.imported_at) < Date.parse(x.updated_at) - 1000);
async function loadInbox() { if (!cloud.url || !codes.adminCode) return; try { inbox = await rpc('br_list', { code: codes.adminCode }) || []; } catch { inbox = []; } cloudUI(); }
async function cloudUI() {
  const box = $('#cloudui'); if (!box) return;
  const ok = cloud.url && cloud.anon && codes.adminCode;
  box.innerHTML = ok ? `
    <button class="btn small blue inboxbtn" id="inboxbtn">Bài từ thành viên${pending().length ? ` <span class="badge">${pending().length}</span>` : ''}</button>
    <div class="help">Mã mời cho thành viên: <span class="kbd">${esc(codes.inviteCode || '')}</span> <button class="btn tiny" data-cl="copyinv">Copy</button></div>
    <div class="help">Thành viên: app → Cài đặt → <b>Soạn bài cùng band</b> → nhập tên + mã mời. (Cần Publish một lần sau khi bật kho.)</div>
    <div class="row-actions"><button class="btn tiny" data-cl="newinv">Đổi mã mời…</button><button class="btn tiny" data-cl="setup">Cấu hình lại</button></div>`
  : `<div class="help">Thành viên có mã mời được tạo bài, sửa thông tin & hợp âm ngay trên điện thoại, ở đâu cũng được, kể cả khi Mac tắt. Bài vào đây chờ bạn nhập vào thư viện.</div>
    <ol class="cl-steps">
      <li>Vào <a href="https://supabase.com/dashboard" target="_blank">supabase.com</a> → tạo tài khoản → <b>New project</b> (gói Free).</li>
      <li><button class="btn tiny blue" data-cl="sql">Tạo đoạn SQL</button> → copy → trong Supabase mở <b>SQL Editor</b> → dán → <b>Run</b>.</li>
      <li>Supabase → <b>Project Settings → API</b>: copy <b>Project URL</b> và khoá <b>anon public</b> dán vào đây:</li>
    </ol>
    <input id="cl-url" placeholder="https://xxxx.supabase.co" value="${esc(cloud.url)}">
    <input id="cl-anon" placeholder="anon public key (eyJ…)" value="${esc(cloud.anon)}" style="margin-top:6px">
    <div class="row-actions" style="margin-top:6px"><button class="btn tiny blue" data-cl="save">Lưu & kiểm tra</button></div>
    <pre class="cl-sql" id="cl-sql" hidden></pre>`;
}
$('#cloudui')?.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-cl]'); if (!b) return; const a = b.dataset.cl;
  if (a === 'sql') {
    if (!codes.adminCode) { codes = { adminCode: rndCode(16), inviteCode: rndCode(8) }; await fetch('/api/cloud', { method: 'POST', body: JSON.stringify(codes) }); }
    const t = (await (await fetch('/supabase/setup.sql')).text()).replaceAll('__INVITE__', codes.inviteCode).replaceAll('__ADMIN__', codes.adminCode);
    const pre = $('#cl-sql'); pre.hidden = false; pre.textContent = t;
    await navigator.clipboard.writeText(t).then(() => toast('Đã copy đoạn SQL — dán vào Supabase SQL Editor rồi bấm Run')).catch(() => toast('Bôi đen đoạn SQL bên dưới rồi copy'));
  }
  if (a === 'save') {
    cloud = { url: $('#cl-url').value.trim().replace(/\/+$/, ''), anon: $('#cl-anon').value.trim() };
    if (!/^https:\/\/.+/.test(cloud.url) || cloud.anon.length < 20) { toast('Kiểm tra lại URL và anon key'); return; }
    if (!codes.adminCode) { toast('Bấm "Tạo đoạn SQL" và chạy nó trong Supabase trước'); return; }
    try { await rpc('br_list', { code: codes.adminCode }); } catch (err) { toast('Chưa kết nối được: ' + err.message + ' — đã chạy đoạn SQL chưa?', 7000); return; }
    lib.cloud = cloud; await save(true); toast('Đã bật kho bài online — bấm Publish để app thành viên nhận', 6000); loadInbox();
  }
  if (a === 'copyinv') { await navigator.clipboard.writeText(codes.inviteCode).catch(() => {}); toast('Đã copy mã mời'); }
  if (a === 'setup') { codes.adminCode = codes.adminCode; cloud = { url: '', anon: '' }; cloudUI(); $('#cl-url').value = lib.cloud?.url || ''; $('#cl-anon').value = lib.cloud?.anon || ''; }
  if (a === 'newinv') {
    const inv = rndCode(8); const t = `update public.br_config set invite_code = '${inv}' where id = 1;`;
    if (!confirm('Mã mời mới: ' + inv + '\nBấm OK để copy đoạn SQL; dán vào Supabase SQL Editor → Run. Mã cũ hết hiệu lực sau khi chạy.')) return;
    await navigator.clipboard.writeText(t).catch(() => prompt('Copy đoạn này:', t));
    codes.inviteCode = inv; await fetch('/api/cloud', { method: 'POST', body: JSON.stringify(codes) }); cloudUI();
  }
  if (a === undefined) return;
});
document.addEventListener('click', (e) => { if (e.target.closest('#inboxbtn')) openInbox(); });
function openInbox() {
  sel = null; renderList(); document.body.classList.add('m-open');
  const main = freshMain(); const t = (x) => new Date(x).toLocaleString('vi-VN');
  const draw = () => {
    const rows = inbox.slice().sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
    main.innerHTML = `<h2>Bài chờ duyệt</h2><div class="help">Bài thành viên tạo hoặc cùng sửa trên điện thoại. <b>Duyệt & nhập</b> = đưa vào thư viện (ghi đè thông tin + hợp âm nếu bài đã có), sau đó bấm Publish để cả band nhận.</div>
      <div class="card">${rows.map(x => { const ex = lib.songs.find(s => s.id === x.id); const pend = !x.imported_at || Date.parse(x.imported_at) < Date.parse(x.updated_at) - 1000;
        return `<div class="inrow ${pend ? 'pend' : ''}"><div><b>${esc(x.song.title || x.id)}</b> <small>${esc(x.song.artist || '')}</small><div class="help">${x.song.createdBy && !ex ? 'Tạo: ' + esc(x.song.createdBy) + ' · ' : ''}Sửa: ${esc((x.editors || []).join(', ') || x.author || '?')} · ${t(x.updated_at)} · ${ex ? 'sửa bài đã có' : 'bài mới'} · ${x.song.bpm || '?'} BPM ${esc(x.song.timeSig || '')} · ${(x.song.chart?.sections || []).length} đoạn${pend ? '' : ' · đã nhập'}</div></div>
          <div class="row-actions"><button class="btn tiny blue" data-imp="${esc(x.id)}">${pend ? 'Duyệt & nhập' : 'Nhập lại'}</button><button class="btn tiny danger" data-rm="${esc(x.id)}">Xoá khỏi kho</button></div></div>`; }).join('') || '<div class="help">Chưa có bài nào.</div>'}</div>`;
  };
  draw(); loadInbox().then(draw);
  main.addEventListener('click', async (e) => {
    const im = e.target.closest('[data-imp]'), rm = e.target.closest('[data-rm]');
    if (im) {
      const x = inbox.find(r => r.id === im.dataset.imp); if (!x) return;
      const FIELDS = ['title', 'artist', 'key', 'bpm', 'timeSig', 'notes', 'lyrics', 'chart', 'countIn', 'durationManual'];
      let s = lib.songs.find(y => y.id === x.id);
      if (s && !confirm(`Ghi đè thông tin + hợp âm của bài "${s.title}" bằng bản của ${x.author || 'thành viên'}?`)) return;
      if (!s) { s = { id: x.id, sheets: [], stems: [], markers: [], offset: 0 }; lib.songs.push(s); }
      for (const f of FIELDS) if (x.song[f] !== undefined) s[f] = x.song[f];
      s.updatedAt = new Date().toISOString();
      await save(true);
      try { await rpc('br_mark', { code: codes.adminCode, sid: x.id, at: x.updated_at }); x.imported_at = x.updated_at; } catch {}
      toast('Đã nhập "' + s.title + '" — nhớ Publish'); cloudUI(); draw(); renderList();
    }
    if (rm) {
      if (!confirm('Xoá bài này khỏi kho online? (Không ảnh hưởng thư viện)')) return;
      try { await rpc('br_remove', { code: codes.adminCode, sid: rm.dataset.rm }); inbox = inbox.filter(r => r.id !== rm.dataset.rm); draw(); cloudUI(); } catch (err) { toast(err.message); }
    }
  });
}
if (ROLE === 'owner') {
  codes = await (await fetch('/api/cloud')).json().catch(() => ({}));
  cloudUI(); loadInbox(); setInterval(loadInbox, 60000);
}
if (ROLE === 'owner') {
  shareUI();
  $('#shareui').addEventListener('click', async (e) => {
    const c = e.target.closest('[data-copy]'); if (c) { await navigator.clipboard.writeText(c.dataset.copy).catch(() => {}); toast('Đã copy link'); return; }
    const b = e.target.closest('[data-sh]'); if (!b) return;
    if (b.dataset.sh === 'off' && !confirm('Tắt chia sẻ? Người đang có link sẽ không vào được nữa.')) return;
    if (b.dataset.sh === 'renew' && !confirm('Đổi link? Link cũ sẽ hết hiệu lực.')) return;
    b.disabled = true; if (b.dataset.sh === 'tunnel') b.textContent = 'Đang mở link…';
    await shareUI(b.dataset.sh);
  });
}
$('#livenew').onclick = () => { if (!confirm('Đổi mã buổi diễn? App của thành viên cần đồng bộ lại mới vào được.')) return; lib.live.code = newCode(); $('#livecode').textContent = lib.live.code; save(); toast('Đã đổi mã — nhớ Publish'); };
renderList(); status();
function fromHash() {
  const [k, id] = location.hash.slice(1).split('/');
  if (!k || !id || (sel && sel.kind === k && sel.id === decodeURIComponent(id))) return;
  { if (k === 'setlist') { side = 'setlists'; $$('.tabs button').forEach(x => x.classList.toggle('active', x.dataset.side === 'setlists')); } open(k, decodeURIComponent(id)); }
}
fromHash();
window.addEventListener('hashchange', fromHash);
