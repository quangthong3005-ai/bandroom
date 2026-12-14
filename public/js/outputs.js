// Output routing panel (leader Mac): pick the audio interface and send Backing / Count / Click to separate outputs.
import { getCtx, unlockAudio, outPrefs, setOutPrefs, routingOn, routeFor, deviceChannels, outChannels, stereoGain, connectRoute, DEFAULT_ROUTES } from './audio.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function routeOptions(n, cur, follow) {
  const o = [];
  if (follow === true) o.push(['count', 'Theo Count']);
  else if (follow) for (const [v, l] of follow) o.push([v, l]);
  for (let i = 1; i < n; i += 2) o.push([`${i}-${i + 1}`, `Out ${i}-${i + 1} (stereo)`]);
  for (let i = 1; i <= n; i++) o.push([String(i), `Out ${i} (mono)`]);
  o.push(['off', 'Tắt']);
  if (!o.some(x => x[0] === cur)) o.unshift([cur, `${cur} (card hiện tại không có)`]);
  return o.map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${l}</option>`).join('');
}

// short test tone on one route (−18 dBFS, 0.6 s) — check the cabling before the show
function testTone(spec, freq) {
  const c = unlockAudio(); const g = stereoGain(c); const o = c.createOscillator();
  o.frequency.value = freq; const t = c.currentTime + 0.03;
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.125, t + 0.02); g.gain.setValueAtTime(0.125, t + 0.55); g.gain.linearRampToValueAtTime(0, t + 0.6);
  o.connect(g); const undo = connectRoute(g, spec); o.start(t); o.stop(t + 0.62); o.onended = undo;
}

/**
 * @param el container
 * @param opts { tracks: song.tracks (to warn on sample-rate mismatch), compact }
 */
export function renderOutputPanel(el, opts = {}) {
  let devices = [];
  const paint = async () => {
    const p = outPrefs(); const on = !!p.on;
    const c = getCtx();
    const n = on ? outChannels() : deviceChannels();
    const r = { ...DEFAULT_ROUTES, ...(p.routes || {}) };
    try { devices = (await navigator.mediaDevices?.enumerateDevices?.() || []).filter(d => d.kind === 'audiooutput'); } catch { devices = []; }
    const named = devices.some(d => d.label);
    const srs = [...new Set(Object.values(opts.tracks || {}).map(t => t.sr).filter(Boolean))];
    const srWarn = srs.length && srs.some(x => x !== c.sampleRate);
    el.innerHTML = `<div class="outp ${on ? 'on' : ''}">
      <label class="outp-head"><input type="checkbox" data-o="on" ${on ? 'checked' : ''}><b>Định tuyến cổng ra</b><small>Backing ra FOH, Count + click ra in-ear — chỉ dùng trên máy leader</small></label>
      ${on ? `<div class="outp-body">
        <div class="outp-row"><span>Card âm thanh</span>
          <select data-o="sink"><option value="">Mặc định của máy</option>${devices.filter(d => d.deviceId && d.deviceId !== 'default').map(d => `<option value="${esc(d.deviceId)}" ${d.deviceId === p.sinkId ? 'selected' : ''}>${esc(d.label || 'Thiết bị ' + d.deviceId.slice(0, 6))}</option>`).join('')}</select>
          ${named ? '' : '<button class="btn-mini" data-o="names">Hiện tên card</button>'}</div>
        <div class="outp-info">${n} cổng ra · âm thanh đang chạy <b>${c.sampleRate} Hz</b>${c.setSinkId ? '' : ' · <span class="warn">Trình duyệt này không chọn được card (dùng Chrome)</span>'}</div>
        ${srWarn ? `<div class="outp-warn">File ${srs.join(' / ')} Hz nhưng âm thanh đang chạy ${c.sampleRate} Hz → bị đổi tần số mẫu. Đặt card về ${srs[0]} Hz trong <b>Audio MIDI Setup</b> rồi <button class="btn-mini" data-o="reload">Tải lại trang</button></div>` : ''}
        ${[['backing', 'Backing', 440, false], ['count', 'Count (đếm + click)', 880, false], ['click', 'Click của app', 1320, true], ['sheet', 'Tiếng sheet', 660, [['click', 'Theo Click'], ['count', 'Theo Count'], ['backing', 'Theo Backing']]]].map(([k, l, f, follow]) => `
          <div class="outp-row"><span>${l}</span><select data-route="${k}">${routeOptions(n, r[k], follow)}</select><button class="btn-mini" data-test="${k}" data-f="${f}" title="Phát tiếng bíp thử ra cổng này">Thử</button></div>`).join('')}
        <div class="outp-info">Click của app chỉ dùng khi bài chưa có Count, và cho đoạn nghỉ giữa các bài.</div>
      </div>` : ''}
    </div>`;
  };
  el.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.o === 'on') { unlockAudio(); setOutPrefs({ on: t.checked }); }
    if (t.dataset.o === 'sink') { setOutPrefs({ sinkId: t.value }); setTimeout(paint, 400); return; }
    if (t.dataset.route) setOutPrefs({ routes: { [t.dataset.route]: t.value } });
    paint();
  });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.o === 'names') { try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(x => x.stop()); } catch {} paint(); }
    if (b.dataset.o === 'reload') location.reload();
    if (b.dataset.test) testTone(routeFor(b.dataset.test), +b.dataset.f);
  });
  const onDev = () => { if (!el.isConnected) { navigator.mediaDevices.removeEventListener('devicechange', onDev); return; } paint(); };
  navigator.mediaDevices?.addEventListener?.('devicechange', onDev);
  paint();
  return { refresh: paint };
}
export { routingOn };
