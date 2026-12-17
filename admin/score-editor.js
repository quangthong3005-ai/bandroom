// BandRoom notation editor (MuseScore-style note input) — admin only.
import * as SC from '/app/js/score.js';
import { getCtx, unlockAudio, stereoOut } from '/app/js/audio.js';
import { renderMixer, level as mixLevel } from '/app/js/mixer.js';
import { songCueTimes, loadCues } from '/app/js/countgen.js';
import { chartLayout, parseTimeSig } from '/app/js/theory.js';
import { t } from '/app/js/i18n.js';

const $ = (s, e = document) => e.querySelector(s);
const $$ = (s, e = document) => [...e.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KEY_FIFTHS = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7,
  Am: 0, Em: 1, Bm: 2, 'F#m': 3, 'C#m': 4, 'G#m': 5, 'D#m': 6, Dm: -1, Gm: -2, Cm: -3, Fm: -4, Bbm: -5, Ebm: -6 };
const DKEYS = { '7': 'w', '6': 'h', '5': 'q', '4': '8', '3': '16', '2': '32' };
const DKEY_OF = Object.fromEntries(Object.entries(DKEYS).map(([k, v]) => [v, k]));

/**
 * openScoreEditor({ song, score|null, file|null, onSave(score) => Promise })
 */
export async function openScoreEditor({ song, score, onSave, toast }) {
  const VF = await SC.loadVexFlow('/app/vendor/vexflow/');
  const ts = song?.timeSig || '4/4';
  const tsu = parseTimeSig(ts);
  if (!score) {
    const pickBeats = +song?.chart?.pickup || 0;
    score = SC.newScore({
      title: song?.title || 'Bản nhạc mới', composer: song?.artist || '', tempo: song?.bpm || 100, timeSig: ts,
      keyFifths: KEY_FIFTHS[song?.key] ?? 0, pickupTicks: pickBeats * (1920 / tsu.unit),
      measures: Math.max(8, (song?.chart ? chartLayout(song.chart, ts).totalBars : 0) + (pickBeats ? 1 : 0)),
    });
  }
  const st = { score, sel: { m: 0, s: 0, i: 0 }, input: false, cur: { m: 0, s: 0, t: 0 }, dur: 'q', dots: 0, last: [], undo: [], redo: [], dirty: false, zoom: 1, layout: null, play: null, textMode: null, slash: true };
  let hovT = null, lastXY = null; const CLIP = (window.__brClip ||= { v: null }); // copy/paste state (clipboard survives closing the editor)

  const root = document.createElement('div'); root.className = 'se'; root.tabIndex = -1;
  root.innerHTML = `
    <div class="se-top">
      <button class="btn ghost" data-a="close">← Đóng</button>
      <input class="ttl" value="${esc(score.title)}" aria-label="Tên bản nhạc">
      <span class="sp"></span>
      <button class="btn ghost" data-a="play" title="Phát từ ô đang chọn (Space)">▶ Phát</button>
      <span class="se-mxw"><button class="btn ghost" data-a="mixer" title="Mixer: Click · Backing · Sheet">Mixer</button><div class="mixpop se-mx" hidden><h5>Nghe sheet</h5><div class="se-mxin"></div></div></span>
      <button class="btn ghost" data-a="settings">Cài đặt bản nhạc</button>
      <button class="btn ghost" data-a="xml" title="Mở được bằng MuseScore, Sibelius, Finale…">MusicXML</button>
      <button class="btn ghost" data-a="print">In / PDF</button>
      <button class="btn primary" data-a="save">Lưu vào bài</button>
    </div>
    <div class="se-pal">
      <div class="g"><button class="pb mode" data-a="mode" title="Chế độ nhập nốt (N)">✎ Nhập nốt<small>N</small></button></div>
      <div class="g"><button class="pb slashb" data-a="slash" title="Ký hiệu tiết tấu (/) — chỉ thể hiện nhịp, không cần cao độ. Gõ A–G lên một dấu tiết tấu để đổi thành nốt cụ thể."><svg viewBox="0 0 24 24" width="18" height="18"><path d="M5 17 L13 7 L17 9 L9 19 Z" fill="currentColor"/><path d="M16.2 8.4V1.5" stroke="currentColor" stroke-width="1.8"/></svg> Tiết tấu<small>/</small></button></div>
      <div class="g">${SC.DUR_ORDER.map(d => `<button class="pb" data-dur="${d}" title="${SC.DUR_NAMES[d]} (${DKEY_OF[d]})">${t(SC.DUR_NAMES[d]).replace(/^Nốt | note$/g, '')}<small>${DKEY_OF[d]}</small></button>`).join('')}
        <button class="pb big" data-a="dot" title="Chấm dôi (.)">•<small>.</small></button></div>
      <div class="g"><button class="pb" data-a="rest" title="Dấu lặng (0)">Lặng<small>0</small></button>
        <button class="pb big" data-acc="1" title="Thăng">♯</button><button class="pb big" data-acc="-1" title="Giáng">♭</button><button class="pb big" data-acc="0" title="Bình">♮</button>
        <button class="pb big" data-a="tie" title="Dấu nối (T hoặc +)">⌒<small>T</small></button></div>
      <div class="g"><button class="pb" data-art="a." title="Staccato">stacc</button><button class="pb" data-art="a>" title="Accent">&gt;</button><button class="pb" data-art="a-" title="Tenuto">ten</button><button class="pb" data-art="a@a" title="Fermata">ferm</button></div>
      <div class="g"><button class="pb" data-a="ch" title="Hợp âm trên nốt (Ctrl/⌘+K)">Hợp âm<small>⌘K</small></button><button class="pb" data-a="ly" title="Lời bài hát (Ctrl/⌘+L)">Lời<small>⌘L</small></button><button class="pb" data-a="txt" title="Chữ (Ctrl/⌘+T)">Chữ<small>⌘T</small></button></div>
      <div class="g"><button class="pb" data-a="addm" title="Thêm ô nhịp cuối (Ctrl/⌘+B)">+ Ô<small>⌘B</small></button><button class="pb" data-a="insm" title="Chèn ô trước ô đang chọn">Chèn ô</button><button class="pb" data-a="delm" title="Xoá ô đang chọn">Xoá ô</button></div>
      <div class="g"><button class="pb big" data-a="undo" title="Hoàn tác (⌘Z)">↶</button><button class="pb big" data-a="redo" title="Làm lại (⇧⌘Z)">↷</button>
        <button class="pb" data-a="zout" aria-label="Thu nhỏ">−</button><button class="pb" data-a="zin" aria-label="Phóng to">+</button></div>
    </div>
    <div class="se-body"><div class="se-page"><div class="se-svg"></div><div class="se-hl"></div><div class="se-hov"></div><div class="se-mr"></div><div class="se-ctx" hidden></div></div>
      <div class="se-text"><span></span><input><button class="btn tiny" data-a="textok">OK</button></div>
      <div class="se-set"></div></div>
    <div class="se-bar"><span id="se-pos"></span><span class="sp"></span>
      <span><span class="kbd">N</span> nhập nốt · <span class="kbd">A</span>–<span class="kbd">G</span> nốt · <span class="kbd">⇧</span>+chữ thêm vào hợp âm · <span class="kbd">2</span>–<span class="kbd">7</span> trường độ · <span class="kbd">.</span> chấm · <span class="kbd">/</span> tiết tấu · <span class="kbd">⌘C</span><span class="kbd">⌘V</span> copy/dán ô · nốt · hợp âm (trỏ chuột vào) · <span class="kbd">0</span> lặng · <span class="kbd">↑↓</span> semitone · <span class="kbd">⌘↑↓</span> quãng 8 · <span class="kbd">←→</span> di chuyển · <span class="kbd">Alt ↑↓</span> đổi khuông · <span class="kbd">Del</span> xoá · <span class="kbd">Space</span> phát</span></div>`;
  document.body.appendChild(root);
  const svgBox = $('.se-svg', root), page = $('.se-page', root), body = $('.se-body', root), hl = $('.se-hl', root), ph = Object.assign(document.createElement('i'), { className: 'se-ph' }), textBox = $('.se-text', root), setBox = $('.se-set', root), hov = $('.se-hov', root), mrBox = $('.se-mr', root), ctxMenu = $('.se-ctx', root);
  hl.appendChild(ph);
  const countCues = song ? songCueTimes(song) : []; // app Count from the chord chart; an uploaded Count file is used only when there is no chart
  renderMixer($('.se-mxin', root), ['click', countCues.length || song?.tracks?.count ? 'count' : null, song?.tracks?.backing ? 'backing' : null, 'sheet'].filter(Boolean), (k, v) => st.play?.setVol(k, v));
  root.focus();

  /* ---------- helpers ---------- */
  const S = () => st.score;
  const snapshot = () => { st.undo.push(JSON.stringify(st.score)); if (st.undo.length > 120) st.undo.shift(); st.redo = []; st.dirty = true; };
  const evAt = (m, s, i) => S().measures[m]?.staves[s]?.[i];
  const selEv = () => evAt(st.sel.m, st.sel.s, st.sel.i);
  const selStart = () => SC.withStarts(S().measures[st.sel.m].staves[st.sel.s])[st.sel.i]?.start || 0;
  function selectAt(m, s, t) {
    const r = SC.eventAt(S(), m, s, t);
    st.sel = { m, s, i: r ? r.i : 0 };
  }
  const fifths = () => S().keyFifths || 0;
  const clefOf = (s) => S().staves[s].clef || 'treble';

  function render() {
    const w = Math.min(1100, body.clientWidth - 48) - 12;
    st.layout = SC.renderScore(VF, svgBox, S(), { width: w, scale: st.zoom, sel: st.input ? null : st.sel, cursor: st.input ? st.cur : null });
    drawRange(); if (lastXY && hovT) showHover(hitAt(lastXY.x, lastXY.y));
    page.classList.toggle('input', st.input);
    $('[data-a="mode"]', root).classList.toggle('on', st.input);
    $$('[data-dur]', root).forEach(b => b.classList.toggle('on', b.dataset.dur === curDur()));
    $('[data-a="dot"]', root).classList.toggle('on', curDots() > 0);
    const e = st.input ? null : selEv();
    $$('[data-art]', root).forEach(b => b.classList.toggle('on', !!e?.art?.includes(b.dataset.art)));
    $('[data-a="tie"]', root).classList.toggle('on', !!e?.tie);
    $('[data-a="slash"]', root).classList.toggle('on', st.input ? st.slash : !!e?.sl);
    const pos = st.input ? st.cur : st.sel;
    const ev = st.input ? null : e;
    const bn = S().firstBar != null ? pos.m - S().firstBar + 1 : pos.m + (S().pickupTicks ? 0 : 1);
    $('#se-pos', root).innerHTML = `${bn >= 1 ? `Ô <b>${bn}</b>` : bn === 0 && S().measures[pos.m]?.cap ? '<b>Ô lấy đà</b>' : '<b>Đếm vào</b>'} · ${t('Khuông')} <b>${pos.s + 1}</b>${st.input ? ' · <b style="color:var(--hl)">' + t(st.slash ? 'Đang nhập tiết tấu' : 'Đang nhập nốt') + '</b> (' + t(SC.DUR_NAMES[st.dur]) + (st.dots ? ' ' + t('chấm') : '') + ')' : ev ? ' · ' + (ev.r ? t('Dấu lặng') : ev.sl ? t('Tiết tấu') : ev.keys.map(k => k.s + (k.a > 0 ? '♯' : k.a < 0 ? '♭' : '') + k.o).join(' ')) + ' · ' + t(SC.DUR_NAMES[ev.d]) + (ev.dots ? ' ' + t('chấm') : '') + (ev.ch ? ' · ' + t('hợp âm') + ' ' + esc(ev.ch) : '') : ''}${st.dirty ? ' · <i>' + t('chưa lưu') + '</i>' : ''}`;
    $('.ttl', root).value = S().title;
  }
  const curDur = () => st.input ? st.dur : (selEv()?.d || st.dur);
  const curDots = () => st.input ? st.dots : (selEv()?.dots || 0);
  function ensureVisible() {
    const n = st.layout?.notes.find(n => n.m === (st.input ? st.cur.m : st.sel.m) && n.s === (st.input ? st.cur.s : st.sel.s));
    const meas = st.layout?.measures.find(x => x.m === (st.input ? st.cur.m : st.sel.m));
    if (!meas) return;
    const y = meas.y * st.zoom + page.offsetTop, h = meas.h * st.zoom;
    if (y < body.scrollTop + 20 || y + h > body.scrollTop + body.clientHeight - 20) body.scrollTo({ top: y - 80, behavior: 'smooth' });
  }

  /* ---------- editing ops ---------- */
  function insertPitch(step, addToChord) {
    const sc = S();
    if (addToChord) {
      const targets = st.input && st.last.length ? st.last : [{ m: st.sel.m, s: st.sel.s, i: st.sel.i }];
      snapshot();
      for (const r of targets) {
        const e = evAt(r.m, r.s, r.i); if (!e || e.r) continue;
        const top = e.keys.reduce((a, k) => (k.o * 7 + 'CDEFGAB'.indexOf(k.s) > a.o * 7 + 'CDEFGAB'.indexOf(a.s) ? k : a), e.keys[0]);
        let k = SC.nearestPitch(step, top, fifths());
        if (k.o * 7 + 'CDEFGAB'.indexOf(k.s) <= top.o * 7 + 'CDEFGAB'.indexOf(top.s)) k = { ...k, o: k.o + 1 };
        if (!e.keys.some(x => x.s === k.s && x.o === k.o)) e.keys.push(k);
      }
      render(); return;
    }
    if (!st.input) {
      const e = selEv(); if (!e) return;
      snapshot();
      const ref = e.r || e.sl ? (SC.prevPitch(sc, st.sel.m, st.sel.s, selStart()) || SC.CLEFS[clefOf(st.sel.s)].def) : e.keys[0];
      const k = SC.nearestPitch(step, ref, fifths());
      delete e.r; delete e.sl; e.keys = [k];
      render(); preview([k]); return;
    }
    const { m, s, t } = st.cur;
    const ref = SC.prevPitch(sc, m, s, t) || SC.CLEFS[clefOf(s)].def;
    const k = SC.nearestPitch(step, ref, fifths());
    st.slash = false;
    writeAtCursor({ keys: [k] });
    preview([k]);
  }
  function writeAtCursor(base) {
    snapshot();
    const len = SC.DUR[st.dur] * (st.dots ? 1.5 : 1);
    const { m, s, t } = st.cur;
    const pos = SC.writeSpan(S(), m, s, t, len, (pc, isLast) => ({ ...SC.clone(base), d: pc.d, dots: pc.dots, ...(base.r ? {} : { tie: !isLast }) }));
    // clean tie=false
    st.last = pos.written.map(w => ({ m: w.m, s: w.s, i: SC.eventAt(S(), w.m, w.s, w.t).i }));
    for (const r of st.last) { const e = evAt(r.m, r.s, r.i); if (e && e.tie === false) delete e.tie; }
    SC.ensureMeasures(S(), pos.m + 2 > S().measures.length ? pos.m + 2 : S().measures.length);
    let { m: nm, t: nt } = pos;
    if (nt >= SC.measureCap(S(), nm) - 0.001) { nm++; nt = 0; SC.ensureMeasures(S(), nm + 1); }
    st.cur = { m: nm, s, t: nt };
    st.sel = { ...st.last[0] };
    render(); ensureVisible();
  }
  function setDuration(d, dots) {
    if (st.input) { st.dur = d; st.dots = dots; render(); return; }
    const e = selEv(); if (!e) return;
    snapshot();
    const t = selStart();
    const len = SC.DUR[d] * (dots ? 1.5 : 1);
    const base = SC.clone(e);
    const pos = SC.writeSpan(S(), st.sel.m, st.sel.s, t, len, (pc, isLast) => ({ ...base, d: pc.d, dots: pc.dots, ...(base.r ? {} : { tie: !isLast || !!base.tie }) }));
    for (const w of pos.written) { const r = SC.eventAt(S(), w.m, w.s, w.t); if (r && r.e.tie === false) delete r.e.tie; }
    selectAt(st.sel.m, st.sel.s, t);
    st.dur = d; st.dots = dots;
    render();
  }
  const SLASH = { sl: true, keys: [{ s: 'B', o: 4 }] };
  function slashAction() {
    if (st.input) { st.slash = true; writeAtCursor(SC.clone(SLASH)); return; }
    const e = selEv(); if (!e) return; snapshot();
    if (e.sl) { delete e.sl; e.keys = [SC.prevPitch(S(), st.sel.m, st.sel.s, selStart()) || SC.CLEFS[clefOf(st.sel.s)].def]; }
    else { delete e.r; Object.assign(e, SC.clone(SLASH)); }
    render();
  }
  function toRest() {
    if (st.input) { writeAtCursor({ r: true }); return; }
    const e = selEv(); if (!e) return;
    snapshot(); e.r = true; delete e.keys; delete e.tie; delete e.art; render();
  }
  function move(dir) {
    if (st.input) {
      const p = SC.nextPos(S(), st.cur.m, st.cur.s, st.cur.t, dir); st.cur = { m: p.m, s: st.cur.s, t: p.t };
    } else {
      const p = SC.nextPos(S(), st.sel.m, st.sel.s, selStart(), dir); selectAt(p.m, st.sel.s, p.t);
    }
    render(); ensureVisible();
  }
  function changeStaff(dir) {
    const n = S().staves.length; if (n < 2) return;
    if (st.input) { st.cur = { ...st.cur, s: (st.cur.s + dir + n) % n, t: 0 }; }
    else { const t = selStart(); const s = (st.sel.s + dir + n) % n; selectAt(st.sel.m, s, t); }
    render();
  }
  function transposeSel(fn) {
    const targets = st.input ? st.last : [st.sel];
    const evs = targets.map(r => evAt(r.m, r.s, r.i)).filter(e => e && !e.r && !e.sl);
    if (!evs.length) return;
    snapshot(); evs.forEach(e => { e.keys = e.keys.map(fn); }); render(); preview(evs[0].keys);
  }
  function setAcc(a) {
    const e = st.input ? evAt(st.last[0]?.m, st.last[0]?.s, st.last[0]?.i) : selEv();
    if (!e || e.r || e.sl) return; snapshot(); e.keys = e.keys.map(k => ({ ...k, a })); render(); preview(e.keys);
  }
  function toggleTie() {
    const r = st.input ? st.last[st.last.length - 1] : st.sel; const e = r && evAt(r.m, r.s, r.i);
    if (!e || e.r) return; snapshot(); if (e.tie) delete e.tie; else e.tie = true; render();
  }
  function toggleArt(a) {
    const e = selEv(); if (!e || e.r) return; snapshot();
    e.art = e.art || []; e.art = e.art.includes(a) ? e.art.filter(x => x !== a) : [...e.art, a]; if (!e.art.length) delete e.art; render();
  }
  function toggleDot() {
    if (st.input) { st.dots = st.dots ? 0 : 1; render(); return; }
    const e = selEv(); if (e) setDuration(e.d, e.dots ? 0 : 1);
  }
  function measureOp(kind) {
    const sc = S(); snapshot();
    const m = st.input ? st.cur.m : st.sel.m;
    if (kind === 'add') { sc.measures.push(SC.emptyMeasure(sc, sc.measures.length)); }
    if (kind === 'ins') { sc.measures.splice(m === 0 && sc.pickupTicks ? 1 : m, 0, SC.emptyMeasure(sc, Math.max(1, m))); }
    if (kind === 'del') {
      if (sc.measures.length <= 1) return;
      const notEmpty = sc.measures[m].staves.some(evs => evs.some(e => !e.r));
      if (notEmpty && !confirm('Ô này có nốt. Xoá?')) { st.undo.pop(); return; }
      sc.measures.splice(m, 1);
      if (m === 0 && sc.pickupTicks) sc.pickupTicks = 0;
      st.sel = { m: Math.min(m, sc.measures.length - 1), s: st.sel.s, i: 0 }; st.cur = { m: st.sel.m, s: st.sel.s, t: 0 };
    }
    render();
  }
  function undo() { if (!st.undo.length) return; st.redo.push(JSON.stringify(st.score)); st.score = JSON.parse(st.undo.pop()); clampSel(); render(); }
  function redo() { if (!st.redo.length) return; st.undo.push(JSON.stringify(st.score)); st.score = JSON.parse(st.redo.pop()); clampSel(); render(); }
  function clampSel() {
    const sc = S(); const m = Math.min(st.sel.m, sc.measures.length - 1); const s = Math.min(st.sel.s, sc.staves.length - 1);
    st.sel = { m, s, i: Math.min(st.sel.i, sc.measures[m].staves[s].length - 1) };
    st.cur = { m: Math.min(st.cur.m, sc.measures.length - 1), s: Math.min(st.cur.s, sc.staves.length - 1), t: 0 };
  }

  /* ---------- text entry (chord symbols, lyrics, text) ---------- */
  function openText(kind) {
    if (st.input) { st.input = false; if (st.last[0]) st.sel = { ...st.last[0] }; render(); }
    const e = selEv(); if (!e) return;
    if (kind === 'ly' && e.r) { toast && toast('Chọn một nốt (không phải dấu lặng) để thêm lời'); return; }
    st.textMode = kind;
    const n = st.layout.notes.find(n => n.m === st.sel.m && n.s === st.sel.s && n.i === st.sel.i) || st.layout.notes.find(n => n.m === st.sel.m && n.s === st.sel.s);
    const stv = st.layout.staves.find(x => x.m === st.sel.m && x.s === st.sel.s);
    const label = { ch: 'Hợp âm', ly: 'Lời', txt: 'Chữ' }[kind];
    $('span', textBox).textContent = label + ' · Enter: lưu & sang nốt kế · Esc: thoát';
    const input = $('input', textBox); input.value = e[kind] || '';
    textBox.style.display = 'flex';
    const x = (n ? n.x : stv.x) * st.zoom + page.offsetLeft;
    const y = (kind === 'ly' ? stv.top + stv.spacing * 4 + 34 : stv.top - 56) * st.zoom + page.offsetTop;
    textBox.style.left = Math.max(8, x - 20) + 'px'; textBox.style.top = y + 'px';
    input.focus(); input.select();
  }
  function commitText(advance) {
    const kind = st.textMode; if (!kind) return;
    const e = selEv(); const v = $('input', textBox).value.trim();
    if (e && (e[kind] || '') !== v) { snapshot(); if (v) e[kind] = v; else delete e[kind]; }
    if (advance) {
      // next event (lyrics skip rests)
      let p = SC.nextPos(S(), st.sel.m, st.sel.s, selStart(), 1); selectAt(p.m, st.sel.s, p.t);
      if (kind === 'ly') { let g = 0; while (selEv()?.r && g++ < 64) { const q = SC.nextPos(S(), st.sel.m, st.sel.s, selStart(), 1); if (q.m === st.sel.m && q.t === selStart()) break; selectAt(q.m, st.sel.s, q.t); } }
      render(); openText(kind);
    } else closeText();
  }
  function closeText() { st.textMode = null; textBox.style.display = 'none'; render(); root.focus(); }
  $('input', textBox).addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); commitText(true); }
    else if (e.key === ' ' && st.textMode === 'ly') { e.preventDefault(); commitText(true); }
    else if (e.key === 'Escape') { commitText(false); }
  });
  $('[data-a="textok"]', textBox).onclick = () => commitText(false);

  /* ---------- settings panel ---------- */
  function openSettings() {
    const sc = S(); const tsx = SC.timeSigOf(sc); const pickBeats = sc.pickupTicks / (1920 / tsx.unit);
    setBox.innerHTML = `<h4>Cài đặt bản nhạc</h4>
      <label>Tên bản nhạc<input id="sx-title" value="${esc(sc.title)}"></label>
      <label>Tác giả / nghệ sĩ<input id="sx-comp" value="${esc(sc.composer)}"></label>
      <div class="row2"><label>Tempo (♩ =)<input id="sx-tempo" type="number" value="${sc.tempo}"></label>
      <label>Nhịp<select id="sx-ts">${['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '9/8', '12/8', '2/2'].map(t => `<option ${sc.timeSig === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
      <div class="row2"><label>Hoá biểu<select id="sx-key">${Object.entries(SC.KEY_NAMES).sort((a, b) => a[0] - b[0]).map(([f, n]) => `<option value="${f}" ${+f === (sc.keyFifths || 0) ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label>Ô lấy đà (phách)<select id="sx-pick"><option value="0">Không</option>${Array.from({ length: tsx.beats - 1 }, (_, i) => `<option value="${i + 1}" ${pickBeats === i + 1 ? 'selected' : ''}>${i + 1} phách</option>`).join('')}</select></label></div>
      <h4 style="margin-top:6px">Khuông nhạc</h4>
      <div id="sx-staves">${sc.staves.map((s, i) => `<div class="stf"><input data-sn="${i}" value="${esc(s.name)}" placeholder="Tên (VD: Piano, Sax)"><select data-sc="${i}">${['treble', 'bass', 'alto'].map(c => `<option value="${c}" ${s.clef === c ? 'selected' : ''}>${{ treble: 'Khoá Sol', bass: 'Khoá Fa', alto: 'Khoá Đô' }[c]}</option>`).join('')}</select><button class="icb x" data-sdel="${i}" ${sc.staves.length < 2 ? 'disabled' : ''}>✕</button></div>`).join('')}</div>
      <div class="row-actions" style="margin-top:4px"><button class="btn tiny" data-sadd="treble">+ Khoá Sol</button><button class="btn tiny" data-sadd="bass">+ Khoá Fa</button><button class="btn tiny" data-sadd="piano">+ Piano (2 khuông)</button></div>
      ${song?.chart?.sections?.length ? `<div class="row-actions"><button class="btn tiny blue" data-a2="fromchart">Lấy hợp âm từ chord chart của bài</button></div>` : ''}
      <div class="row-actions"><button class="btn small primary" data-a2="apply">Áp dụng</button><button class="btn small" data-a2="close">Đóng</button></div>
      <p class="se-help">Đổi nhịp hoặc ô lấy đà sẽ tự chia lại ô nhịp (nốt vượt vạch nhịp được nối bằng dấu nối).</p>`;
    setBox.classList.add('show');
  }
  setBox.addEventListener('click', (e) => {
    const sc = S();
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.sdel) { snapshot(); const i = +b.dataset.sdel; sc.staves.splice(i, 1); sc.measures.forEach(m => m.staves.splice(i, 1)); clampSel(); render(); openSettings(); }
    if (b.dataset.sadd) {
      snapshot();
      const add = b.dataset.sadd === 'piano' ? [{ name: 'Piano', clef: 'treble', group: 'p' + Date.now() }, { name: '', clef: 'bass' }] : [{ name: '', clef: b.dataset.sadd }];
      if (add.length === 2) add[1].group = add[0].group;
      for (const s of add) { sc.staves.push(s); sc.measures.forEach((m, mi) => m.staves.push(SC.decompose(SC.measureCap(sc, mi)).map(x => ({ r: true, ...x })))); }
      render(); openSettings();
    }
    if (b.dataset.a2 === 'close') setBox.classList.remove('show');
    if (b.dataset.a2 === 'fromchart') { chordsFromChart(); setBox.classList.remove('show'); }
    if (b.dataset.a2 === 'apply') {
      snapshot();
      sc.title = $('#sx-title').value; sc.composer = $('#sx-comp').value; sc.tempo = +$('#sx-tempo').value || 100;
      sc.keyFifths = +$('#sx-key').value;
      $$('[data-sn]', setBox).forEach(i => sc.staves[+i.dataset.sn].name = i.value);
      $$('[data-sc]', setBox).forEach(i => sc.staves[+i.dataset.sc].clef = i.value);
      const nts = $('#sx-ts').value; const unit = +nts.split('/')[1];
      const npk = +$('#sx-pick').value * (1920 / unit);
      if (nts !== sc.timeSig || npk !== (sc.pickupTicks || 0)) SC.rebar(sc, nts, npk);
      clampSel(); render(); setBox.classList.remove('show'); toast && toast('Đã cập nhật');
    }
  });
  function chordsFromChart() {
    const sc = S(); snapshot();
    const L = chartLayout(song.chart, sc.timeSig); const tpb = 1920 / SC.timeSigOf(sc).unit;
    const pick = sc.pickupTicks || 0;
    for (const ch of L.chords) { if (/^l$/i.test(ch.c)) continue; // L = lặng, no chord symbol
      let abs = ch.start * tpb + pick; if (abs < 0) continue;
      let m = 0; while (abs >= SC.measureCap(sc, m) - 0.001) { abs -= SC.measureCap(sc, m); m++; SC.ensureMeasures(sc, m + 1); }
      let r = SC.eventAt(sc, m, 0, abs);
      if (r && r.start !== abs && r.e.r) { SC.writeSpan(sc, m, 0, abs, r.end - abs, (pc) => ({ r: true, d: pc.d, dots: pc.dots })); r = SC.eventAt(sc, m, 0, abs); }
      if (r) r.e.ch = ch.c;
    }
    render();
  }

  /* ---------- playback ---------- */
  let bkBuf = null, bkKey = '';
  const bufs = {};
  async function trackBuffer(k) {
    const b = song?.tracks?.[k]; if (!b) return null;
    const url = `/media/${song.id}/${b.file}?v=${b.v || ''}`;
    if (bufs[k]?.url === url) return bufs[k].buf;
    toast && toast(k === 'count' ? 'Đang nạp track Count…' : 'Đang nạp backing track…');
    const r = await fetch(url); if (!r.ok) throw new Error(`Không mở được file ${k === 'count' ? 'Count' : 'backing'} (${r.status})`);
    const buf = await getCtx().decodeAudioData(await r.arrayBuffer()); bufs[k] = { url, buf }; return buf;
  }
  const backingBuffer = () => trackBuffer('backing');
  async function togglePlay() {
    if (st.play) { st.play.stop(); st.play = null; hl.style.display = 'none'; $('[data-a="play"]', root).textContent = '▶ Phát'; return; }
    unlockAudio();
    const from = st.input ? st.cur.m : st.sel.m;
    const sc = S();
    let backing = null;
    if (song?.tracks?.backing) {
      try { backing = { buffer: await backingBuffer(), offset: +song.offset || 0, bar1: sc.firstBar ?? (sc.pickupTicks ? 1 : 0), from: sc.countIn || 0 }; }
      catch (err) { toast && toast(err.message + ' — phát không có backing', 4000); }
    }
    let countFile = null;
    if (song?.tracks?.count && !countCues.length) { try { countFile = { buffer: await trackBuffer('count'), offset: +song.offset || 0, bar1: sc.firstBar ?? (sc.pickupTicks ? 1 : 0), from: sc.countIn || 0, vol: mixLevel('count') }; } catch (err) { toast && toast(err.message, 4000); } }
    let count = null;
    if (countCues.length) { try { count = { cues: countCues, lib: await loadCues(getCtx(), countCues.map(q => q.key)), bar1: sc.firstBar ?? (sc.pickupTicks ? 1 : 0), vol: mixLevel('count') }; } catch {} }
    let leadIn = 0;
    if (from === 0) { const ms = SC.scoreEvents(sc).measureStarts; const b1s = ms[sc.firstBar ?? (sc.pickupTicks ? 1 : 0)] || 0;
      if (backing) leadIn = Math.max(leadIn, (+song.offset || 0) - b1s); // play the click bar(s) at the head of the backing
      if (count?.cues?.length) leadIn = Math.max(leadIn, -(b1s + Math.min(...count.cues.map(q => q.t))) + 0.05); }
    if (st.play) return;
    $('[data-a="play"]', root).textContent = '■ Dừng';
    let lastM = -1;
    st.play = SC.playScore(getCtx(), sc, from, (p) => {
      if (!p) { st.play = null; hl.style.display = 'none'; $('[data-a="play"]', root).textContent = '▶ Phát'; return; }
      const meas = st.layout.measures.find(x => x.m === p.m); if (!meas) return;
      hl.style.display = 'block';
      Object.assign(hl.style, { left: meas.x * st.zoom + 6 + 'px', top: meas.y * st.zoom + 8 + 'px', width: meas.w * st.zoom + 'px', height: meas.h * st.zoom + 'px' });
      const px = SC.xAtTick(st.layout, sc, p.m, p.tick); // line glides onto each note as it sounds
      if (px) ph.style.left = (px.x - meas.x) * st.zoom + 'px';
      if (p.m !== lastM) { lastM = p.m; const y = meas.y * st.zoom + page.offsetTop; if (y < body.scrollTop + 40 || y + meas.h * st.zoom > body.scrollTop + body.clientHeight - 40) body.scrollTo({ top: y - 120, behavior: 'smooth' }); }
    }, { clickVol: mixLevel('click'), sheetVol: mixLevel('sheet'), backing: backing && { ...backing, vol: mixLevel('backing') }, count, countFile, leadIn });
  }
  function preview(keys) {
    try { const c = unlockAudio(); const t = c.currentTime + 0.01;
      for (const k of keys) { const o = c.createOscillator(), g = c.createGain(); o.type = 'triangle'; o.frequency.value = 440 * Math.pow(2, (SC.midiOf(k) - 69) / 12); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.2, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35); o.connect(g); g.connect(stereoOut()); o.start(t); o.stop(t + 0.4); }
    } catch {}
  }

  /* ---------- mouse ---------- */
  svgBox.addEventListener('mousedown', (ev) => {
    if (st.textMode) closeText();
    const r = svgBox.getBoundingClientRect();
    const x = (ev.clientX - r.left) / st.zoom, y = (ev.clientY - r.top) / st.zoom;
    const cand = st.layout.staves.filter(s => x >= s.x && x <= s.x + s.w && y >= s.top - 40 && y <= s.top + s.spacing * 4 + 40);
    if (!cand.length) return;
    const stv = cand.reduce((a, b) => Math.abs(y - (a.top + a.spacing * 2)) < Math.abs(y - (b.top + b.spacing * 2)) ? a : b);
    const notes = st.layout.notes.filter(n => n.m === stv.m && n.s === stv.s);
    const allRest = S().measures[stv.m].staves[stv.s].every(e => e.r);
    let t;
    if (allRest || !notes.length) {
      const meas = st.layout.measures.find(mm => mm.m === stv.m);
      const cap = SC.measureCap(S(), stv.m);
      const grid = SC.DUR[st.input ? st.dur : 'q'];
      t = Math.max(0, Math.min(cap - grid, Math.floor(((x - meas.sx) / (meas.x + meas.w - meas.sx)) * cap / grid) * grid));
      if (!st.input) { const rr = SC.eventAt(S(), stv.m, stv.s, t); t = rr ? rr.start : 0; }
    } else {
      const n = notes.reduce((a, b) => Math.abs(x - (a.x + a.w / 2)) < Math.abs(x - (b.x + b.w / 2)) ? a : b);
      t = SC.withStarts(S().measures[stv.m].staves[stv.s])[n.i].start;
    }
    if (st.input) {
      st.cur = { m: stv.m, s: stv.s, t };
      if (st.slash) writeAtCursor(SC.clone(SLASH));
      else { const k = SC.pitchFromY(stv, y, fifths()); writeAtCursor({ keys: [k] }); preview([k]); }
    } else { selectAt(stv.m, stv.s, t); render(); }
    root.focus();
  });

  /* ---------- copy / paste: point at a bar, a note or a chord symbol → ⌘C, point at the target → ⌘V (or right-click) ---------- */
  // clipboard survives closing the editor, so bars can go from one song to another
  const xyOf = (ev) => { const r = svgBox.getBoundingClientRect(); return { x: (ev.clientX - r.left) / st.zoom, y: (ev.clientY - r.top) / st.zoom }; };
  function hitAt(x, y) {
    if (!st.layout) return null;
    const cand = st.layout.staves.filter(v => x >= v.x && x <= v.x + v.w && y >= v.top - 52 && y <= v.top + v.spacing * 4 + 30);
    if (!cand.length) return null;
    const v = cand.reduce((a, b) => Math.abs(y - (a.top + a.spacing * 2)) < Math.abs(y - (b.top + b.spacing * 2)) ? a : b);
    const meas = st.layout.measures.find(mm => mm.m === v.m);
    const notes = st.layout.notes.filter(n => n.m === v.m && n.s === v.s);
    const near = notes.length ? notes.reduce((a, b) => Math.abs(x - (a.x + a.w / 2)) < Math.abs(x - (b.x + b.w / 2)) ? a : b) : null;
    const evs = SC.withStarts(S().measures[v.m].staves[v.s]);
    const box = (n, top, h) => ({ x: n.x - 6, y: top, w: Math.max(n.w, 14) + 12, h });
    if (near && Math.abs(x - (near.x + near.w / 2)) <= Math.max(14, near.w / 2 + 8)) {
      const r = evs[near.i];
      if (y < v.top - 4 && v.s === 0) return { type: 'chord', m: v.m, s: v.s, i: near.i, t: r?.start || 0, ch: r?.e.ch || '', box: box(near, v.top - 46, 40) };
      if (y >= v.top - 4) return { type: 'note', m: v.m, s: v.s, i: near.i, t: r?.start || 0, box: box(near, v.top - 6, v.spacing * 4 + 12) };
    }
    return { type: 'measure', m: v.m, s: v.s, box: { x: meas.x, y: meas.y - 4, w: meas.w, h: meas.h + 8 } };
  }
  const place = (el, b) => Object.assign(el.style, { display: 'block', left: b.x * st.zoom + 6 + 'px', top: b.y * st.zoom + 8 + 'px', width: b.w * st.zoom + 'px', height: b.h * st.zoom + 'px' });
  const LABEL = { measure: 'ô', note: 'nốt', chord: 'hợp âm' };
  function showHover(t) { hovT = t; if (!t || st.input) { hov.style.display = 'none'; return; } hov.className = 'se-hov ' + t.type; hov.dataset.tip = tipFor(t); place(hov, t.box); }
  const barNo = (m) => { const f = S().firstBar; const n = f != null ? m - f + 1 : m + (S().pickupTicks ? 0 : 1); return n >= 1 ? n : n === 0 ? 'lấy đà' : 'đếm vào'; };
  function tipFor(t) {
    const c = CLIP.v; const can = c && (c.type === t.type);
    const what = t.type === 'measure' ? `ô ${barNo(t.m)}` : t.type === 'chord' ? (t.ch ? `hợp âm ${t.ch}` : 'chỗ đặt hợp âm') : 'nốt';
    return `⌘C copy ${what}${can ? ` · ⌘V dán ${c.type === 'measure' ? (c.data.length > 1 ? c.data.length + ' ô' : 'ô') : c.type === 'chord' ? c.ch : 'nốt'}` : ''}`;
  }
  // bar range: shift-click bars to copy several at once
  function drawRange() {
    if (!st.mr || !st.layout) { mrBox.innerHTML = ''; return; }
    const [a, b] = [Math.min(...st.mr), Math.max(...st.mr)];
    mrBox.innerHTML = st.layout.measures.filter(mm => mm.m >= a && mm.m <= b).map(mm => `<i style="left:${mm.x * st.zoom + 6}px;top:${(mm.y - 4) * st.zoom + 8}px;width:${mm.w * st.zoom}px;height:${(mm.h + 8) * st.zoom}px"></i>`).join('');
  }
  function copyTarget(t) {
    t = t || hovT || { type: 'note', ...st.sel, t: selStart() };
    const sc = S();
    if (t.type === 'measure') {
      const [a, b] = st.mr && st.mr.includes(t.m) ? [Math.min(...st.mr), Math.max(...st.mr)] : [t.m, t.m];
      CLIP.v = { type: 'measure', data: sc.measures.slice(a, b + 1).map(m => SC.clone(m.staves)), caps: sc.measures.slice(a, b + 1).map((_, k) => SC.measureCap(sc, a + k)) };
      toast(a === b ? `Đã copy ô ${barNo(a)} — trỏ vào ô khác, ⌘V để dán` : `Đã copy ${b - a + 1} ô (${barNo(a)}–${barNo(b)})`);
    } else if (t.type === 'chord') {
      const e = evAt(t.m, t.s, t.i); if (!e?.ch) { toast('Chỗ này chưa có hợp âm'); return; }
      CLIP.v = { type: 'chord', ch: e.ch }; toast(`Đã copy hợp âm ${e.ch}`);
    } else {
      const e = evAt(t.m, t.s, t.i); if (!e) return;
      const c = SC.clone(e); delete c.ch; delete c.ly; delete c.txt; delete c.tie;
      CLIP.v = { type: 'note', e: c }; toast('Đã copy ' + (c.r ? 'dấu lặng' : c.sl ? 'dấu tiết tấu' : 'nốt') + ' — trỏ vào nốt khác, ⌘V');
    }
    showHover(hovT);
  }
  function pasteTarget(t) {
    const c = CLIP.v; if (!c) { toast('Chưa copy gì'); return; }
    t = t || hovT || { type: c.type === 'measure' ? 'measure' : 'note', ...st.sel, t: selStart() };
    const sc = S();
    if (c.type === 'measure') {
      const m0 = t.m; snapshot(); SC.ensureMeasures(sc, m0 + c.data.length);
      let warn = false;
      c.data.forEach((staves, k) => { const m = sc.measures[m0 + k]; if (Math.abs(SC.measureCap(sc, m0 + k) - c.caps[k]) > 1) warn = true;
        m.staves = m.staves.map((old, si) => staves[si] ? SC.clone(staves[si]) : old); });
      toast(`Đã dán ${c.data.length > 1 ? c.data.length + ' ô ' : ''}vào ô ${barNo(m0)}${warn ? ' — lưu ý: ô đích khác số phách' : ''}`);
      selectAt(m0, st.sel.s, 0); render(); return;
    }
    if (t.type === 'measure') { // pasting a note/chord while pointing at a bar → its first note
      const r = SC.withStarts(sc.measures[t.m].staves[t.s])[0]; t = { ...t, type: c.type === 'chord' ? 'chord' : 'note', i: 0, t: r?.start || 0 };
    }
    if (c.type === 'chord') { const e = evAt(t.m, t.s, t.i); if (!e) return; snapshot(); e.ch = c.ch; render(); toast(`Đã dán hợp âm ${c.ch}`); return; }
    const old = evAt(t.m, t.s, t.i); if (!old) return; const keepCh = old.ch;
    snapshot();
    const len = SC.evTicks(c.e);
    const pos = SC.writeSpan(sc, t.m, t.s, t.t, len, (pc, isLast) => ({ ...SC.clone(c.e), d: pc.d, dots: pc.dots, ...(c.e.r ? {} : { tie: !isLast }) }));
    if (keepCh) { const r = SC.eventAt(sc, t.m, t.s, t.t); if (r) sc.measures[t.m].staves[t.s][r.i].ch = keepCh; }
    selectAt(t.m, t.s, t.t); render(); toast('Đã dán nốt');
  }
  svgBox.addEventListener('mousemove', (ev) => { lastXY = xyOf(ev); showHover(hitAt(lastXY.x, lastXY.y)); });
  svgBox.addEventListener('mouseleave', () => showHover(null));
  svgBox.addEventListener('mousedown', (ev) => {
    if (ev.button !== 0) return;
    const p = xyOf(ev); const t = hitAt(p.x, p.y);
    if (t?.type === 'measure' && !st.input) { st.mr = ev.shiftKey && st.mr ? [st.mr[0], t.m] : [t.m, t.m]; setTimeout(drawRange, 0); }
    else if (!ev.shiftKey) { st.mr = null; drawRange(); }
  }, true);
  svgBox.addEventListener('contextmenu', (ev) => {
    ev.preventDefault(); const p = xyOf(ev); const t = hitAt(p.x, p.y); if (!t) return;
    const c = CLIP.v; const items = [];
    const what = t.type === 'measure' ? `ô ${barNo(t.m)}` : t.type === 'chord' ? (t.ch ? `hợp âm ${t.ch}` : 'hợp âm') : 'nốt';
    items.push(['copy', `Copy ${st.mr && t.type === 'measure' && st.mr[0] !== st.mr[1] && st.mr.includes(t.m) ? (Math.abs(st.mr[1] - st.mr[0]) + 1) + ' ô đã chọn' : what}`]);
    if (c) items.push(['paste', `Dán ${c.type === 'measure' ? (c.data.length > 1 ? c.data.length + ' ô' : 'ô') : c.type === 'chord' ? 'hợp âm ' + c.ch : 'nốt'} vào đây`]);
    if (t.type !== 'measure') { const mt = { ...t, type: 'measure' }; items.push(['copym', `Copy cả ô ${barNo(t.m)}`]); ctxMenu._m = mt; }
    ctxMenu.innerHTML = items.map(([a, l]) => `<button data-cx="${a}">${l}</button>`).join('');
    const r = page.getBoundingClientRect(); Object.assign(ctxMenu.style, { left: ev.clientX - r.left + 'px', top: ev.clientY - r.top + 'px' }); ctxMenu.hidden = false; ctxMenu._t = t;
  });
  ctxMenu.addEventListener('mousedown', (e) => e.stopPropagation());
  ctxMenu.addEventListener('click', (e) => { const b = e.target.closest('[data-cx]'); if (!b) return; const a = b.dataset.cx; ctxMenu.hidden = true;
    if (a === 'copy') copyTarget(ctxMenu._t); if (a === 'paste') pasteTarget(ctxMenu._t); if (a === 'copym') copyTarget(ctxMenu._m); root.focus(); });
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('.se-ctx')) ctxMenu.hidden = true; });

  /* ---------- keyboard ---------- */
  root.addEventListener('keydown', (e) => {
    if (e.target.closest('input, select, textarea') && !e.target.classList.contains('se')) { if (e.target.classList.contains('ttl') && e.key === 'Enter') root.focus(); return; }
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key;
    let handled = true;
    if (mod && k.toLowerCase() === 'z') e.shiftKey ? redo() : undo();
    else if (mod && k.toLowerCase() === 'y') redo();
    else if (mod && k.toLowerCase() === 'c') copyTarget();
    else if (mod && k.toLowerCase() === 'v') pasteTarget();
    else if (mod && k.toLowerCase() === 'k') openText('ch');
    else if (mod && k.toLowerCase() === 'l') openText('ly');
    else if (mod && k.toLowerCase() === 't') openText('txt');
    else if (mod && k.toLowerCase() === 'b') measureOp('add');
    else if (mod && k.toLowerCase() === 's') save();
    else if (mod && k === 'ArrowUp') transposeSel(x => ({ ...x, o: x.o + 1 }));
    else if (mod && k === 'ArrowDown') transposeSel(x => ({ ...x, o: x.o - 1 }));
    else if (e.altKey && k === 'ArrowUp') changeStaff(-1);
    else if (e.altKey && k === 'ArrowDown') changeStaff(1);
    else if (mod) handled = false;
    else if (k === 'n' || k === 'N') { st.input = !st.input; if (st.input) { st.cur = { m: st.sel.m, s: st.sel.s, t: selStart() }; st.last = []; } render(); }
    else if (k === 'Escape') { if (setBox.classList.contains('show')) setBox.classList.remove('show'); else { st.input = false; if (st.last[0]) st.sel = { ...st.last[0] }; render(); } }
    else if (/^[a-gA-G]$/.test(k)) insertPitch(k.toUpperCase(), e.shiftKey);
    else if (DKEYS[k]) setDuration(DKEYS[k], st.input ? st.dots : 0);
    else if (k === '/') slashAction();
    else if (k === '.') toggleDot();
    else if (k === '0') toRest();
    else if (k === 'ArrowUp') transposeSel(x => SC.shiftSemitone(x, 1, fifths()));
    else if (k === 'ArrowDown') transposeSel(x => SC.shiftSemitone(x, -1, fifths()));
    else if (k === 'ArrowLeft') move(-1);
    else if (k === 'ArrowRight') move(1);
    else if (k === 'Delete' || k === 'Backspace') { if (st.input) { move(-1); st.input = false; selectAt(st.cur.m, st.cur.s, st.cur.t); toRest(); st.input = true; } else toRest(); }
    else if (k === 't' || k === 'T' || k === '+') toggleTie();
    else if (k === ' ') togglePlay();
    else handled = false;
    if (handled) e.preventDefault();
  });

  /* ---------- toolbar ---------- */
  root.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.closest('.se-set') || b.closest('.se-text')) return;
    const a = b.dataset.a;
    if (b.dataset.dur) setDuration(b.dataset.dur, st.input ? st.dots : (selEv()?.dots || 0));
    if (b.dataset.acc) setAcc(+b.dataset.acc);
    if (b.dataset.art) toggleArt(b.dataset.art);
    if (a === 'mode') { st.input = !st.input; if (st.input) { st.cur = { m: st.sel.m, s: st.sel.s, t: selStart() }; st.last = []; } render(); }
    if (a === 'dot') toggleDot();
    if (a === 'slash') { if (st.input) { st.slash = !st.slash; render(); } else slashAction(); }
    if (a === 'mixer') { const pop = $('.se-mx', root); pop.hidden = !pop.hidden; }
    if (a === 'rest') toRest();
    if (a === 'tie') toggleTie();
    if (a === 'ch' || a === 'ly' || a === 'txt') openText(a);
    if (a === 'addm') measureOp('add');
    if (a === 'insm') measureOp('ins');
    if (a === 'delm') measureOp('del');
    if (a === 'undo') undo();
    if (a === 'redo') redo();
    if (a === 'zin') { st.zoom = Math.min(1.6, st.zoom + 0.1); render(); }
    if (a === 'zout') { st.zoom = Math.max(0.6, st.zoom - 0.1); render(); }
    if (a === 'play') togglePlay();
    if (a === 'settings') setBox.classList.contains('show') ? setBox.classList.remove('show') : openSettings();
    if (a === 'xml') download(`${S().title || 'score'}.musicxml`, SC.toMusicXML(S()), 'application/vnd.recordare.musicxml+xml');
    if (a === 'print') printScore();
    if (a === 'save') save();
    if (a === 'close') close();
    if (!b.closest('.se-top') || a !== 'close') root.focus();
  });
  $('.ttl', root).addEventListener('input', (e) => { S().title = e.target.value; st.dirty = true; });

  function download(name, text, type) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name.replace(/[\\/:*?"<>|]/g, '-'); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function printScore() {
    const tmp = document.createElement('div'); tmp.style.cssText = 'position:absolute;left:-9999px;width:760px'; document.body.appendChild(tmp);
    SC.renderScore(VF, tmp, S(), { width: 740 });
    const svg = tmp.innerHTML; tmp.remove();
    const w = window.open('', '_blank');
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(S().title)}</title><style>@page{size:A4;margin:12mm}body{margin:0}svg{width:100%;height:auto}</style></head><body>${svg}<script>setTimeout(()=>print(),300)<\/script></body></html>`);
    w.document.close();
  }
  async function save() {
    try { await onSave(SC.clone(S())); st.dirty = false; render(); toast && toast('Đã lưu bản nhạc ✓'); }
    catch (err) { toast && toast('Lỗi lưu: ' + err.message); }
  }
  function close() {
    if (st.dirty && !confirm('Bản nhạc chưa lưu. Đóng không lưu?')) return;
    st.play?.stop(); root.remove(); window.removeEventListener('resize', onResize);
  }
  const onResize = () => render();
  window.addEventListener('resize', onResize);
  render();
  return { close };
}
