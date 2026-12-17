import { routingOn, outPrefs, setOutPrefs, outChannels, deviceChannels, unlockAudio, DEFAULT_ROUTES, outputDevices, revealDeviceNames, getCtx } from './audio.js';
import { routeOptions, setRouteDevices } from './outputs.js';
import { canRouteToDevices } from './audio.js';
// Mini mixer shared by the admin score editor and the member app: Click · Backing · Sheet (volume + mute), remembered on this device.
const KEY = 'br.mix3';
const DEF = { click: { v: 0.9, m: false }, count: { v: 1, m: false }, backing: { v: 0.9, m: false }, sheet: { v: 0.8, m: false } };
export const MIX_LABEL = { click: 'Click', count: 'Count', backing: 'Backing', sheet: 'Sheet' };
export function getMix() { let x = {}; try { x = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {} return Object.fromEntries(Object.keys(DEF).map(k => [k, { ...DEF[k], ...(x[k] || {}) }])); }
export function setMix(k, patch) { const m = getMix(); m[k] = { ...m[k], ...patch }; try { localStorage.setItem(KEY, JSON.stringify(m)); } catch {} window.dispatchEvent(new CustomEvent('br-mix', { detail: { k, level: level(k, m) } })); return m; }
export const level = (k, m = getMix()) => m[k].m ? 0 : m[k].v;
// render into `el`; keys = channels to show; onChange(k, level) applies it to the audio graph
const FOLLOW = { click: [['count', 'Theo Count'], ['backing', 'Theo Backing']], count: false, backing: false, sheet: [['click', 'Theo Click'], ['count', 'Theo Count'], ['backing', 'Theo Backing']] };
export function renderMixer(el, keys, onChange) {
  let devs = { list: [], named: true, canPick: !!getCtx().setSinkId };
  const loadDevs = () => outputDevices().then(d => { devs = d; setRouteDevices(d.list); if (el.isConnected) draw(); }).catch(() => {});
  const draw = () => {
    const m = getMix();
    const on = routingOn(); const multiDev = canRouteToDevices() && devs.list.length > 1; const multi = on || deviceChannels() > 2 || multiDev;
    const n = on ? outChannels() : deviceChannels(); const r = { ...DEFAULT_ROUTES, ...(outPrefs().routes || {}) };
    const sink = outPrefs().sinkId || '';
    const dev = devs.canPick ? `<label class="mx3-dev"><span>Phát ra</span><select data-sink><option value="">Theo hệ thống</option>${devs.list.map(d => `<option value="${d.deviceId}" ${d.deviceId === sink ? 'selected' : ''}>${(d.label || 'Thiết bị ' + d.deviceId.slice(0, 6)).replace(/[<>&"]/g, '')}</option>`).join('')}</select>${devs.named ? '' : '<button class="mx3-names" data-names>Hiện tên</button>'}</label>`
      : '<div class="mx3-dev"><span>Phát ra</span><b>Theo cài đặt hệ thống</b></div>';
    el.innerHTML = `<div class="mx3">${dev}${keys.map(k => `<div class="mx3-ch ${m[k].m ? 'muted' : ''}" data-k="${k}">
      <button class="mx3-m" data-mute="${k}" aria-label="Tắt/bật ${MIX_LABEL[k]}">${m[k].m ? '🔇' : '🔊'}</button>
      <span class="mx3-l">${MIX_LABEL[k]}</span>
      <input type="range" min="0" max="1.5" step="0.01" value="${m[k].v}" data-vol="${k}" aria-label="Âm lượng ${MIX_LABEL[k]}">
      <b class="mx3-v">${Math.round(m[k].v * 100)}</b>
      ${on ? `<label class="mx3-out"><span>Ra</span><select data-route="${k}">${routeOptions(n, r[k], FOLLOW[k])}</select></label>` : ''}</div>`).join('')}
      ${on && Object.values(r).some(v => /^dev:/.test(v)) ? `<label class="mx3-comp"><span>Bù lệch thiết bị</span><input type="range" min="-150" max="150" step="1" value="${+(outPrefs().devComp ?? 0)}" data-comp><b>${+(outPrefs().devComp ?? 0)} ms</b></label>` : ''}
      ${multi ? `<label class="mx3-rt"><input type="checkbox" data-rt ${on ? 'checked' : ''}> Định tuyến cổng ra (${n} cổng${multiDev ? ` · ${devs.list.length} thiết bị` : ''})</label>` : '<div class="mx3-hint">Máy này có 2 cổng ra — cắm tai nghe hoặc card nhiều kênh để chia từng kênh ra nơi riêng.</div>'}</div>`;
  };
  draw();
  el.onchange = (e) => {
    if (e.target.dataset.route) { setOutPrefs({ routes: { [e.target.dataset.route]: e.target.value } }); return; }
    if (e.target.hasAttribute('data-rt')) { unlockAudio(); setOutPrefs({ on: e.target.checked }); draw(); }
    if (e.target.hasAttribute('data-sink')) { unlockAudio(); setOutPrefs({ sinkId: e.target.value }); }
  };
  window.addEventListener('br-routing', () => { if (el.isConnected && !el.contains(document.activeElement)) draw(); });
  el.oninput = (e) => { if (e.target.hasAttribute('data-comp')) { setOutPrefs({ devComp: +e.target.value }); e.target.nextElementSibling.textContent = e.target.value + ' ms'; return; } const k = e.target.dataset.vol; if (!k) return; const v = +e.target.value; const m = setMix(k, { v, m: false }); e.target.closest('.mx3-ch').classList.remove('muted'); e.target.closest('.mx3-ch').querySelector('.mx3-v').textContent = Math.round(v * 100); e.target.closest('.mx3-ch').querySelector('.mx3-m').textContent = '🔊'; onChange(k, level(k, m)); };
  el.onclick = (e) => { if (e.target.closest('[data-names]')) { e.stopPropagation(); revealDeviceNames().then(loadDevs); return; } const b = e.target.closest('[data-mute]'); if (!b) return; e.stopPropagation(); const k = b.dataset.mute; const m = setMix(k, { m: !getMix()[k].m }); draw(); onChange(k, level(k, m)); };
  loadDevs(); navigator.mediaDevices?.addEventListener?.('devicechange', loadDevs);
  return { redraw: draw };
}
