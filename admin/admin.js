const $ = (s, e = document) => e.querySelector(s);
const $$ = (s, e = document) => [...e.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtT = (s) => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0'); };
const fmtMB = (b) => (b / 1e6).toFixed(1) + ' MB';
const toast = (m, ms = 2800) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms); };

const SLOTS = [
  ['drums', 'Drums', '#FF5A5F'], ['bass', 'Bass', '#A47CFF'], ['guitar', 'Guitar', '#FF9F40'], ['keys', 'Keys', '#3DB9FF'],
  ['others', 'Others', '#2ED3A0'], ['vocal', 'Guide vocal', '#FF6FB5'], ['click', 'Click / Count', '#9AA4B2'],
];
const SLOT_ORDER = SLOTS.map(s => s[0]);
const slotColor = (n) => (SLOTS.find(s => n.startsWith(s[0])) || [0, 0, '#2ED3A0'])[2];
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
let saveT = null, saving = Promise.resolve();
function save(now = false) {
  clearTimeout(saveT);
  const go = () => {
    saving = saving.then(async () => {
      const r = await fetch('/api/library', { method: 'PUT', body: JSON.stringify(lib) });
      const fresh = await r.json();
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

async function status() {
  const s = await (await fetch('/api/status')).json();
  const total = Object.values(lib.files || {}).reduce((n, f) => n + f.size, 0);
  const parts = [`${lib.songs.length} bài · ${fmtMB(total)}`];
  parts.push(s.converter ? `nén audio: ${s.converter}` : '<span class="warn">chưa có afconvert/ffmpeg — WAV sẽ không được nén</span>');
  if (!s.git) parts.push('<span class="warn">thư mục chưa là git repo</span>');
  else parts.push(s.git.changes ? `<span class="warn">${s.git.changes} thay đổi chưa publish</span>` : 'đã publish hết');
  $('#status').innerHTML = parts.join('<br>');
  $('#status').title = (s.lan || []).map(u => 'Thử trên điện thoại cùng Wi-Fi: ' + u).join('\n');
}

/* ---------- side list ---------- */
function renderList() {
  const f = $('#filter').value.toLowerCase();
  const list = $('#list');
  if (side === 'songs') {
    list.innerHTML = lib.songs.filter(s => !f || `${s.title} ${s.artist}`.toLowerCase().includes(f))
      .sort((a, b) => a.title.localeCompare(b.title, 'vi'))
      .map(s => `<div class="item ${sel?.kind === 'song' && sel.id === s.id ? 'active' : ''}" data-id="${esc(s.id)}">
        <span class="dots">${s.sheets.length ? '📄' : ''}${s.stems.length ? ' 🎚' + s.stems.length : ''}</span>
        <b>${esc(s.title)}</b><small>${esc(s.artist || '—')} · ${s.key || '?'} · ${s.bpm || '?'} BPM${s.duration ? ' · ' + fmtT(s.duration) : ''}</small></div>`).join('') || '<div class="placeholder">Chưa có bài</div>';
  } else {
    list.innerHTML = lib.setlists.filter(s => !f || s.name.toLowerCase().includes(f))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .map(s => `<div class="item ${sel?.kind === 'setlist' && sel.id === s.id ? 'active' : ''}" data-id="${esc(s.id)}">
        <b>${esc(s.name)}</b><small>${s.date || 'chưa có ngày'} · ${esc(s.venue || '')} · ${s.items.filter(i => i.type !== 'break').length} bài</small></div>`).join('') || '<div class="placeholder">Chưa có setlist</div>';
  }
}
$('#list').addEventListener('click', (e) => { const it = e.target.closest('.item'); if (!it) return; open(side === 'songs' ? 'song' : 'setlist', it.dataset.id); });
$('#filter').addEventListener('input', renderList);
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

function open(kind, id) {
  sel = { kind, id }; renderList();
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

/* ---------- song editor ---------- */
const parseMarkers = (txt) => txt.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
  const m = /^(?:(\d+):)?(\d+(?:[.,]\d+)?)\s+(.+)$/.exec(l); if (!m) return null;
  return { t: (+(m[1] || 0)) * 60 + parseFloat(m[2].replace(',', '.')), label: m[3].trim() };
}).filter(Boolean);
const markersText = (ms) => (ms || []).map(m => `${Math.floor(m.t / 60)}:${(m.t % 60).toFixed(m.t % 1 ? 1 : 0).padStart(m.t % 1 ? 4 : 2, '0')} ${m.label}`).join('\n');

function freshMain() { const o = $('#main'); const n = o.cloneNode(false); o.replaceWith(n); return n; }
function songEditor(song) {
  if (!song) return;
  const main = freshMain();
  main.innerHTML = `
    <h2>${esc(song.title)}</h2><div class="help">ID: ${esc(song.id)} · thư mục public/content/songs/${esc(song.id)}/</div>
    <h3>Thông tin</h3>
    <div class="grid">
      <label class="c3">Tên bài<input data-f="title" value="${esc(song.title)}"></label>
      <label class="c3">Ca sĩ / nghệ sĩ gốc<input data-f="artist" value="${esc(song.artist)}"></label>
      <label class="c1">Tone<input data-f="key" value="${esc(song.key)}" placeholder="Am"></label>
      <label class="c1">BPM<input data-f="bpm" type="number" step="0.01" value="${song.bpm || ''}"></label>
      <label class="c1">Nhịp<select data-f="timeSig">${['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '12/8'].map(t => `<option ${song.timeSig === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="c1" title="Thời điểm (giây) của phách 1 ô nhịp đầu tiên trong backing track — để click khớp nhạc">Phách 1 lúc (giây)<input data-f="offset" type="number" step="0.001" value="${song.offset || 0}"></label>
      <label class="c2">Thời lượng (khi chưa có stems)<input data-f="durationManual" placeholder="m:ss" value="${song.durationManual ? fmtT(song.durationManual) : ''}"></label>
      <label class="c3">Ghi chú hiện trên sheet<input data-f="notes" value="${esc(song.notes)}" placeholder="VD: Capo 2 · intro piano solo"></label>
      <label class="c3">Đoạn (marker) — mỗi dòng "phút:giây Tên"<textarea data-f="markers" rows="5" placeholder="0:00 Intro&#10;0:16 Verse 1&#10;0:48 Chorus">${esc(markersText(song.markers))}</textarea></label>
      <div class="c3 help">Marker hiện thành nút nhảy đoạn + lặp đoạn trong mixer của thành viên.<br>Mẹo: trong Logic mở Marker List, đọc thời gian từng marker và dán vào đây.<br><br>Nếu backing track có khoảng lặng/count-in ở đầu, nhập "Phách 1 lúc" để click của app khớp nhịp.</div>
    </div>
    <div class="row-actions"><button class="btn danger" id="delsong">Xoá bài</button><span class="saved"></span></div>

    <h3>Sheet nhạc (PDF / PNG / JPG)</h3>
    <div class="drop" id="sheetdrop">Kéo thả sheet vào đây hoặc bấm để chọn · nhiều file sẽ hiện theo thứ tự<input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp" hidden></div>
    <div class="sheets" id="sheets"></div>

    <h3>Backing track stems</h3>
    <div class="opts">
      <label><input type="checkbox" id="mono" ${localStorage.getItem('adm.mono') !== '0' ? 'checked' : ''}> Chuyển mono (nhẹ RAM điện thoại, khuyên dùng)</label>
      <label>Bitrate <select id="kbps">${[96, 128, 160, 192].map(k => `<option ${(+localStorage.getItem('adm.kbps') || 128) === k ? 'selected' : ''}>${k}</option>`).join('')}</select> kbps AAC</label>
    </div>
    <div class="drop" id="bulkdrop">Kéo thả <b>tất cả stems</b> của bài vào đây — tự nhận Drums / Bass / Guitar / Keys / Vocal / Click / Others theo tên file<input type="file" multiple accept="audio/*,.wav,.aif,.aiff,.m4a,.mp3,.flac" hidden></div>
    <div class="stems" id="stems" style="margin-top:12px"></div>
    <div class="row-actions"><input id="customstem" placeholder="Thêm stem khác (VD: strings, brass, perc)" style="max-width:320px"><button class="btn small" id="addstem">+ Thêm stem</button></div>`;

  main.addEventListener('input', (e) => {
    const f = e.target.dataset.f; if (!f) return;
    let v = e.target.value;
    if (f === 'bpm' || f === 'offset') v = +v || 0;
    if (f === 'markers') v = parseMarkers(v);
    if (f === 'durationManual') { const m = /^(\d+):(\d{1,2})$/.exec(v.trim()); v = m ? +m[1] * 60 + +m[2] : 0; }
    song[f] = v; song.updatedAt = new Date().toISOString();
    if (f === 'title') $('h2', main).textContent = v;
    save();
  });
  $('#mono').onchange = (e) => localStorage.setItem('adm.mono', e.target.checked ? '1' : '0');
  $('#kbps').onchange = (e) => localStorage.setItem('adm.kbps', e.target.value);
  $('#delsong').onclick = async () => {
    if (!confirm(`Xoá bài "${song.title}" cùng toàn bộ sheet & stems?`)) return;
    lib.songs = lib.songs.filter(s => s !== song);
    lib.setlists.forEach(sl => sl.items = sl.items.filter(i => i.songId !== song.id));
    await fetch('/api/delete-song', { method: 'POST', body: JSON.stringify({ id: song.id }) });
    await save(true); sel = null; renderList(); $('#main').innerHTML = '<div class="placeholder">Đã xoá.</div>';
  };

  // sheets
  const renderSheetsList = () => {
    $('#sheets').innerHTML = song.sheets.map((sh, i) => `<div class="sheet">
      <div class="thumb">${sh.type === 'pdf' ? 'PDF' : `<img src="/content/${sh.file}" alt="">`}</div>
      <div class="bar"><button class="btn tiny" data-mv="-1" data-i="${i}">◀</button><a class="btn tiny" href="/content/${sh.file}" target="_blank">Mở</a><button class="btn tiny" data-mv="1" data-i="${i}">▶</button><button class="btn tiny danger" data-del="${i}">✕</button></div></div>`).join('');
  };
  renderSheetsList();
  $('#sheets').onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.mv) { const i = +b.dataset.i, j = i + +b.dataset.mv; if (j < 0 || j >= song.sheets.length) return; [song.sheets[i], song.sheets[j]] = [song.sheets[j], song.sheets[i]]; }
    if (b.dataset.del) { const [sh] = song.sheets.splice(+b.dataset.del, 1); await fetch('/api/delete-file', { method: 'POST', body: JSON.stringify({ file: sh.file }) }); }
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

  // stems
  const extra = [];
  const renderStems = () => {
    const names = [...new Set([...song.stems.map(s => s.name), ...SLOT_ORDER, ...extra])];
    $('#stems').innerHTML = names.map(n => {
      const st = song.stems.find(s => s.name === n); const slot = SLOTS.find(s => s[0] === n);
      const label = st?.label || slot?.[1] || n;
      const size = st && lib.files?.[st.file]?.size;
      return `<div class="slot ${st ? '' : 'empty'}" style="--c:${slotColor(n)}" data-name="${esc(n)}">
        <div class="head"><b>${esc(label)}</b>
          <button class="btn tiny" data-pick>${st ? 'Thay' : 'Chọn file'}</button>${st ? '<button class="btn tiny danger" data-rm>✕</button>' : ''}</div>
        ${st ? `<div class="meta">${esc(st.file.split('/').pop())} · ${fmtT(st.duration)}${size ? ' · ' + fmtMB(size) : ''}</div><audio controls preload="none" src="/content/${st.file}"></audio>` : '<div class="meta">Kéo thả file vào ô này</div>'}
        <div class="progress" hidden><i></i></div>
        <input type="file" accept="audio/*,.wav,.aif,.aiff,.m4a,.mp3,.flac" hidden></div>`;
    }).join('');
    $$('#stems .slot').forEach(el => {
      const name = el.dataset.name;
      const input = $('input[type=file]', el);
      $('[data-pick]', el).onclick = () => input.click();
      input.onchange = () => input.files[0] && uploadStem(name, input.files[0], el);
      $('[data-rm]', el)?.addEventListener('click', async () => {
        const i = song.stems.findIndex(s => s.name === name); const [st] = song.stems.splice(i, 1);
        await fetch('/api/delete-file', { method: 'POST', body: JSON.stringify({ file: st.file }) });
        await save(true); renderStems();
      });
      el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('over'); });
      el.addEventListener('dragleave', () => el.classList.remove('over'));
      el.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); el.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) uploadStem(name, f, el); });
    });
  };
  async function uploadStem(name, file, el) {
    const pr = el && $('.progress', el); if (pr) pr.hidden = false;
    try {
      const duration = await audioDuration(file);
      const r = await upload(file, { song: song.id, kind: 'stem', name, duration, mono: $('#mono').checked ? '1' : '0', kbps: $('#kbps').value }, (f) => { if (pr) $('i', pr).style.width = Math.round(f * 100) + '%'; });
      const slot = SLOTS.find(s => s[0] === name);
      const st = { name, label: slot?.[1] || name.replace(/^\w/, c => c.toUpperCase()), file: r.file, duration: r.duration };
      const i = song.stems.findIndex(s => s.name === name);
      if (i >= 0) song.stems[i] = st; else song.stems.push(st);
      song.stems.sort((a, b) => ((SLOT_ORDER.indexOf(a.name) + 1) || 99) - ((SLOT_ORDER.indexOf(b.name) + 1) || 99));
      song.updatedAt = new Date().toISOString();
      if (r.note) toast(`${name}: ${r.note}`);
      await save(true);
    } catch (e) { toast('Lỗi tải ' + file.name + ': ' + e.message, 5000); }
    renderStems();
  }
  renderStems();
  dropzone($('#bulkdrop'), async (files) => {
    const used = {};
    const plan = [...files].map(f => { let n = guessSlot(f.name); used[n] = (used[n] || 0) + 1; if (used[n] > 1) n = `${n}-${used[n]}`; return [n, f]; });
    toast('Đang xử lý ' + plan.length + ' stems: ' + plan.map(p => p[0]).join(', '), 4000);
    for (const [n, f] of plan) { if (!SLOT_ORDER.includes(n)) extra.push(n); renderStems(); await uploadStem(n, f, $(`#stems .slot[data-name="${n}"]`)); }
    toast('Xong ' + plan.length + ' stems ✓');
  });
  $('#addstem').onclick = () => { const v = $('#customstem').value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-'); if (!v) return; extra.push(v); $('#customstem').value = ''; renderStems(); };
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
        <div class="help">Kéo ⋮⋮ để sắp xếp. "Tone" để trống = dùng tone gốc của bài. Ghi chú hiện to trên màn hình thành viên khi diễn.</div>
      </div>
      <div class="picker"><input id="pf" placeholder="Tìm bài để thêm…"><div id="plist" style="margin-top:8px"></div></div>
    </div>`;
  main.addEventListener('input', (e) => {
    const f = e.target.dataset.f;
    if (f) { sl[f] = e.target.value; if (f === 'name') $('h2', main).textContent = sl.name; save(); return; }
    const it = e.target.closest('.it'); if (it && e.target.dataset.k) { sl.items[+it.dataset.i][e.target.dataset.k] = e.target.value; save(); }
  });
  $('#delsl').onclick = async () => { if (!confirm('Xoá setlist này?')) return; lib.setlists = lib.setlists.filter(x => x !== sl); await save(true); sel = null; renderList(); main.innerHTML = '<div class="placeholder">Đã xoá.</div>'; };
  $('#dup').onclick = async () => {
    const name = prompt('Tên setlist mới?', sl.name + ' (copy)'); if (!name) return;
    const { id } = await (await fetch('/api/new-id?kind=setlist&title=' + encodeURIComponent(name))).json();
    lib.setlists.push({ ...structuredClone(sl), id, name }); await save(true); open('setlist', id);
  };
  $('#addbrk').onclick = () => { sl.items.push({ type: 'break', label: 'Nghỉ 15 phút' }); renderItems(); save(); };

  let dragFrom = null;
  function renderItems() {
    let n = 0; let total = 0;
    $('#items').innerHTML = sl.items.map((it, i) => {
      if (it.type === 'break') return `<div class="it brk" draggable="true" data-i="${i}"><span class="handle">⋮⋮</span><span class="n">—</span><input data-k="label" value="${esc(it.label)}"><button class="x" data-rm="${i}">×</button></div>`;
      const s = lib.songs.find(x => x.id === it.songId); total += s?.duration || 0;
      return `<div class="it" draggable="true" data-i="${i}"><span class="handle">⋮⋮</span><span class="n">${++n}</span>
        <b>${esc(s?.title || '(bài đã xoá)')}<small>${esc(s?.key || '?')} · ${s?.bpm || '?'} BPM · ${fmtT(s?.duration)}</small></b>
        <input data-k="key" value="${esc(it.key)}" placeholder="${esc(s?.key || 'Tone')}" title="Đổi tone cho buổi này">
        <input data-k="note" value="${esc(it.note)}" placeholder="Ghi chú (VD: nối liền bài sau)">
        <button class="x" data-rm="${i}">×</button></div>`;
    }).join('') || '<div class="placeholder">Bấm bài bên phải để thêm vào setlist</div>';
    $('#total').innerHTML = `<b>${n}</b> bài · tổng nhạc <b>${fmtT(total)}</b>`;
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
    const f = $('#pf').value.toLowerCase();
    $('#plist').innerHTML = lib.songs.filter(s => !f || `${s.title} ${s.artist}`.toLowerCase().includes(f)).sort((a, b) => a.title.localeCompare(b.title, 'vi'))
      .map(s => `<div class="p" data-id="${esc(s.id)}"><span>${esc(s.title)}</span><small>${esc(s.key)} · ${s.bpm || ''}${sl.items.some(i => i.songId === s.id) ? ' ✓' : ''}</small></div>`).join('');
  };
  $('#pf').oninput = renderPicker;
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

/* ---------- boot ---------- */
lib = await (await fetch('/api/library')).json();
lib.songs ||= []; lib.setlists ||= []; lib.files ||= {};
$('#band').value = lib.band || '';
renderList(); status();
function fromHash() {
  const [k, id] = location.hash.slice(1).split('/');
  if (!k || !id || (sel && sel.kind === k && sel.id === decodeURIComponent(id))) return;
  { if (k === 'setlist') { side = 'setlists'; $$('.tabs button').forEach(x => x.classList.toggle('active', x.dataset.side === 'setlists')); } open(k, decodeURIComponent(id)); }
}
fromHash();
window.addEventListener('hashchange', fromHash);
