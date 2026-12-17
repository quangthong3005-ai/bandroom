// BandRoom Admin — chạy trên máy của admin: `npm run admin` rồi mở http://localhost:5174
// Không cần thư viện ngoài. Ghi trực tiếp vào public/content/, publish bằng git push.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { ROOT, PUB, CONTENT, MEDIA, INDEX, readLibrary, writeLibrary, rebuild, rebuildSongs, slugify } from '../tools/library.mjs';
import { attachLive } from './live-server.mjs';

// Supervisor: the process started from Terminal keeps the window attached and re-launches the server
// whenever it asks to restart (exit code 75 after an in-app update), so updates never leave Admin down.
if (!process.env.BR_CHILD) {
  const run = (first) => {
    const c = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1).filter(a => first || a !== '--open')], { stdio: 'inherit', env: { ...process.env, BR_CHILD: '1', ...(first ? {} : { BR_RESTART: '1' }) } });
    c.on('exit', (code) => { if (code === 75) { console.log('↻ Khởi động lại Admin với bản mới…'); setTimeout(() => run(false), 200); } else process.exit(code ?? 0); });
  };
  process.on('SIGINT', () => {}); process.on('SIGTERM', () => process.exit(0));
  run(true);
  await new Promise(() => {});
}

const run = promisify(execFile);
const PORT = +process.env.PORT || 5174;
const ADMIN = path.join(ROOT, 'admin');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.command': 'text/plain',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
  '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.sql': 'text/plain; charset=utf-8', '.aif': 'audio/aiff', '.aiff': 'audio/aiff' };

async function which(cmd) { try { await run(process.platform === 'win32' ? 'where' : 'which', [cmd]); return true; } catch { return false; } }
const tools = { afconvert: await which('afconvert'), ffmpeg: await which('ffmpeg'), ffprobe: await which('ffprobe'), afinfo: await which('afinfo'), git: await which('git'), cloudflared: await which('cloudflared') };
// internet link for editors: `cloudflared tunnel --url` (free quick tunnel, no account). Requests through it are never treated as local.
const tunnel = { proc: null, url: '', err: '' };
function startTunnel() {
  return new Promise((resolve) => {
    if (tunnel.proc) return resolve();
    if (!tools.cloudflared) { tunnel.err = 'Chưa cài cloudflared — trong Terminal chạy: brew install cloudflared'; return resolve(); }
    tunnel.err = ''; tunnel.url = '';
    const pr = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    tunnel.proc = pr; let done = false;
    const onData = (d) => { const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(d)); if (m && !tunnel.url) { tunnel.url = m[0]; if (!done) { done = true; resolve(); } } };
    pr.stdout.on('data', onData); pr.stderr.on('data', onData);
    pr.on('exit', () => { tunnel.proc = null; tunnel.url = ''; if (!done) { done = true; tunnel.err = 'Không mở được link internet'; resolve(); } });
    setTimeout(() => { if (!done) { done = true; if (!tunnel.url) tunnel.err = 'Đang mở link internet… thử lại sau vài giây'; resolve(); } }, 20000);
  });
}
function stopTunnel() { try { tunnel.proc?.kill(); } catch {} tunnel.proc = null; tunnel.url = ''; }
process.on('exit', stopTunnel); process.on('SIGINT', () => { stopTunnel(); process.exit(0); });

/* ---------- helpers ---------- */
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const readBody = (req) => new Promise((ok, no) => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); req.on('error', no); });
const inside = (base, p) => { const r = path.resolve(base, p); return r.startsWith(path.resolve(base) + path.sep) ? r : null; };

async function serveStatic(res, base, rel, req) {
  const abs = inside(base, decodeURIComponent(rel || 'index.html'));
  if (!abs) return send(res, 403, 'forbidden', 'text/plain');
  let st; try { st = await fsp.stat(abs); } catch { return send(res, 404, 'not found', 'text/plain'); }
  if (st.isDirectory()) return serveStatic(res, base, path.join(rel, 'index.html'), req);
  const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  if (range) { // needed for <audio> seeking in Safari
    const start = range[1] ? +range[1] : 0, end = range[2] ? +range[2] : st.size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    return fs.createReadStream(abs, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
  fs.createReadStream(abs).pipe(res);
}

async function probeDuration(abs) {
  try {
    if (tools.afinfo) { const { stdout } = await run('afinfo', [abs]); const m = /estimated duration:\s*([\d.]+)/.exec(stdout); if (m) return +m[1]; }
    if (tools.ffprobe) { const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', abs]); if (+stdout) return +stdout; }
  } catch {}
  return 0;
}

// ---- đọc thông số file gốc: định dạng, sample rate, số kênh, bit depth, thời lượng ----
async function readHead(abs, n = 1 << 16) { const fh = await fsp.open(abs, 'r'); try { const b = Buffer.alloc(n); const { bytesRead } = await fh.read(b, 0, n, 0); return b.subarray(0, bytesRead); } finally { await fh.close(); } }
function parseWav(b, size) {
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') return null;
  let o = 12, f = null, dataLen = 0;
  while (o + 8 <= b.length) {
    const id = b.toString('ascii', o, o + 4), len = b.readUInt32LE(o + 4);
    if (id === 'fmt ') { let tag = b.readUInt16LE(o + 8); if (tag === 0xFFFE && len >= 40) tag = b.readUInt16LE(o + 32); f = { tag, ch: b.readUInt16LE(o + 10), sr: b.readUInt32LE(o + 12), bpsec: b.readUInt32LE(o + 16), align: b.readUInt16LE(o + 20), bits: b.readUInt16LE(o + 22) }; }
    if (id === 'data') { dataLen = Math.min(len, size - (o + 8)); break; }
    o += 8 + len + (len & 1);
  }
  if (!f || !dataLen) return null;
  return { fmt: f.tag === 3 ? 'WAV float' : f.tag === 1 ? 'WAV' : 'WAV (' + f.tag + ')', sr: f.sr, ch: f.ch, bits: f.bits, dur: dataLen / f.bpsec, pcm: f.tag === 1 || f.tag === 3 };
}
async function probeAudio(abs) {
  const size = (await fsp.stat(abs)).size;
  const w = parseWav(await readHead(abs), size); if (w) return { ...w, size };
  const ext = path.extname(abs).slice(1).toUpperCase();
  try {
    if (tools.ffprobe) {
      const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate,channels,bits_per_raw_sample,bits_per_sample,sample_fmt:format=duration', '-of', 'json', abs]);
      const j = JSON.parse(stdout); const st = j.streams?.[0] || {};
      const bits = +st.bits_per_raw_sample || +st.bits_per_sample || 0;
      return { fmt: ext + (st.codec_name ? ' · ' + st.codec_name : ''), sr: +st.sample_rate || 0, ch: +st.channels || 0, bits, dur: +j.format?.duration || 0, size, float: /flt|dbl/.test(st.sample_fmt || '') };
    }
    if (tools.afinfo) {
      const { stdout } = await run('afinfo', [abs]);
      const m = /(\d+) ch,\s+(\d+) Hz/.exec(stdout) || [];
      const bits = /(?:Int|Float)(\d+)/.exec(stdout)?.[1] || /(\d+) bits(?! per)/.exec(stdout)?.[1] || 0;
      return { fmt: ext, sr: +m[2] || 0, ch: +m[1] || 0, bits: +bits, dur: +(/estimated duration:\s*([\d.]+)/.exec(stdout)?.[1] || 0), size, float: /Float/.test(stdout) };
    }
  } catch {}
  return { fmt: ext, sr: 0, ch: 0, bits: 0, dur: 0, size };
}
// AIFF/CAF (Chrome không giải mã được) -> WAV cùng bit depth: không mất chất lượng
async function toWavLossless(src, dst, info) {
  const bits = [16, 24, 32].includes(info.bits) ? info.bits : 24;
  if (tools.afconvert) { await run('afconvert', ['-f', 'WAVE', '-d', info.float ? 'LEF32' : 'LEI' + bits, src, dst]); return true; }
  if (tools.ffmpeg) { await run('ffmpeg', ['-y', '-v', 'error', '-i', src, '-c:a', info.float ? 'pcm_f32le' : `pcm_s${bits}le`, dst]); return true; }
  return false;
}

// WAV/AIFF/FLAC… -> AAC .m4a (mono tuỳ chọn) để nhẹ cho điện thoại
async function toAac(src, dst, { mono, kbps }) {
  if (tools.afconvert) {
    const args = ['-f', 'm4af', '-d', 'aac', '-b', String(kbps * 1000), '-q', '127', '-s', '0'];
    if (mono) args.push('-c', '1');
    await run('afconvert', [...args, src, dst]);
    return true;
  }
  if (tools.ffmpeg) {
    await run('ffmpeg', ['-y', '-v', 'error', '-i', src, ...(mono ? ['-ac', '1'] : []), '-c:a', 'aac', '-b:a', kbps + 'k', '-movflags', '+faststart', dst]);
    return true;
  }
  return false;
}

/* ---------- self-update: Admin shows "Có bản mới" and can pull + restart itself ---------- */
const upd = { behind: 0, checkedAt: 0, busy: false };
async function checkUpdate() {
  if (!tools.git || upd.busy) return;
  try {
    await run('git', ['fetch', '--quiet', 'origin'], { cwd: ROOT, timeout: 30000 });
    const { stdout } = await run('git', ['rev-list', '--count', 'HEAD..@{u}'], { cwd: ROOT });
    // only count commits that change the app (not library publishes from this Mac)
    const { stdout: files } = await run('git', ['diff', '--name-only', 'HEAD...@{u}'], { cwd: ROOT });
    upd.behind = files.split('\n').some(f => f && !f.startsWith('public/content/')) ? +stdout.trim() || 0 : 0;
  } catch { /* offline: ignore */ }
  upd.checkedAt = Date.now();
}
setTimeout(checkUpdate, 3000); setInterval(checkUpdate, 15 * 60e3);

async function libSave(lib) { const r = await rebuild(lib); await writeLibrary(r.lib); return r.lib; }
// one change at a time (two quick saves from Admin + an editor must not interleave read → merge → write)
let libLock = Promise.resolve();
const locked = (fn) => { const p = libLock.then(fn); libLock = p.catch(() => {}); return p; };
// change counter for Admin's polling: song id -> seq of its last change (GET /api/library?since=seq returns only those)
const BOOT = Date.now().toString(36); let seq = 0; const songSeq = new Map(); const goneSeq = new Map();
const bump = (ids, gone = []) => { seq++; for (const id of ids) { songSeq.set(id, seq); goneSeq.delete(id); } for (const id of gone) { goneSeq.set(id, seq); songSeq.delete(id); } };
// Admin sends only what changed: {patch:1, songs:[changed songs], deleted:[ids], setlists, ...top-level fields}
async function applyPatch(patch, role) {
  const lib = await readLibrary();
  const byId = new Map(lib.songs.map(s => [s.id, s]));
  const t = (s) => Date.parse(s?.updatedAt || 0) || 0;
  const touched = [], gone = [];
  for (const inc of patch.songs || []) {
    if (!inc || !inc.id) continue;
    const cur = byId.get(inc.id);
    if (role === 'editor') {
      if (!cur) { if (deletedIds.has(inc.id)) continue; const ns = { id: inc.id, sheets: [], stems: [], markers: [] }; for (const f of EDITOR_FIELDS) if (inc[f] !== undefined) ns[f] = inc[f]; lib.songs.push(ns); byId.set(ns.id, ns); editorTouched.add(inc.id); touched.push(inc.id); continue; }
      if (t(inc) > t(cur)) { const ns = { ...cur }; for (const f of EDITOR_FIELDS) if (inc[f] !== undefined) ns[f] = inc[f]; lib.songs[lib.songs.indexOf(cur)] = ns; byId.set(ns.id, ns); editorTouched.add(inc.id); touched.push(inc.id); }
      continue;
    }
    if (cur && editorTouched.has(inc.id) && t(cur) > t(inc)) continue; // an editor changed it more recently
    if (cur) lib.songs[lib.songs.indexOf(cur)] = inc; else lib.songs.push(inc);
    byId.set(inc.id, inc); touched.push(inc.id);
  }
  if (role !== 'editor') {
    const del = new Set((patch.deleted || []).filter(id => byId.has(id)));
    if (del.size) { lib.songs = lib.songs.filter(s => !del.has(s.id)); gone.push(...del); }
    if (Array.isArray(patch.setlists)) lib.setlists = patch.setlists;
    for (const [k, v] of Object.entries(patch)) if (!['patch', 'songs', 'deleted', 'setlists', 'files', 'version', 'schema'].includes(k)) lib[k] = v;
  }
  const r = await rebuildSongs(lib, touched);
  await writeLibrary(r.lib);
  bump(touched, gone);
  return { version: r.lib.version, files: r.lib.files, seq: BOOT + '.' + seq, songs: r.songs };
}

/* ---------- roles ----------
   owner  = this Mac (direct localhost, not through a tunnel): everything.
   editor = anyone with the share key: create songs, edit info + chord chart. No delete, upload, sheet/score, export, setlists, publish.
   none   = everyone else on the network: only the member app (/app, /content, Live). */
const SHARE_FILE = path.join(ROOT, '.bandroom-share.json');
let share = { key: '', on: false };
try { share = { ...share, ...JSON.parse(fs.readFileSync(SHARE_FILE, 'utf8')) }; } catch {}
const saveShare = () => fsp.writeFile(SHARE_FILE, JSON.stringify(share, null, 2)).catch(() => {});
const newKey = () => crypto.randomBytes(9).toString('base64url');
const cookieKey = (req) => (/(?:^|;\s*)brkey=([\w-]+)/.exec(req.headers.cookie || '') || [])[1];
function roleOf(req, url) {
  const fwd = req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'];
  const local = !fwd && /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || '');
  if (local) return 'owner';
  const k = url.searchParams.get('key') || req.headers['x-br-key'] || cookieKey(req);
  return share.on && share.key && k === share.key ? 'editor' : 'none';
}
const EDITOR_FIELDS = ['title', 'artist', 'key', 'bpm', 'timeSig', 'notes', 'chart', 'countIn', 'durationManual', 'updatedAt'];
const editorTouched = new Set(); const deletedIds = new Set();
// merge an incoming library into the server's copy (several people may edit at once)
function mergeLibrary(server, incoming, role) {
  const byId = new Map(server.songs.map(s => [s.id, s]));
  const t = (s) => Date.parse(s?.updatedAt || 0) || 0;
  if (role === 'editor') {
    for (const inc of incoming.songs || []) {
      const cur = byId.get(inc.id);
      if (!cur) { if (deletedIds.has(inc.id)) continue; const ns = { id: inc.id, sheets: [], stems: [], markers: [] }; for (const f of EDITOR_FIELDS) if (inc[f] !== undefined) ns[f] = inc[f]; server.songs.push(ns); editorTouched.add(inc.id); continue; }
      if (t(inc) > t(cur)) { for (const f of EDITOR_FIELDS) if (inc[f] !== undefined) cur[f] = inc[f]; editorTouched.add(inc.id); }
    }
    return server;
  }
  // owner: takes everything, except songs an editor changed more recently, and songs the owner hasn't seen yet
  const incIds = new Set((incoming.songs || []).map(s => s.id));
  const songs = (incoming.songs || []).map(inc => { const cur = byId.get(inc.id); return cur && editorTouched.has(inc.id) && t(cur) > t(inc) ? cur : inc; });
  for (const cur of server.songs) if (!incIds.has(cur.id) && !deletedIds.has(cur.id) && editorTouched.has(cur.id)) songs.push(cur);
  return { ...incoming, songs };
}

/* ---------- API ---------- */
async function api(req, res, url) {
  const p = url.pathname;
  const role = roleOf(req, url);
  if (p === '/api/whoami') return send(res, 200, { role });
  const EDITOR_OK = ['/api/library', '/api/new-id', '/api/status'];
  if (role === 'none' || (role === 'editor' && !EDITOR_OK.includes(p))) return send(res, 403, { error: 'Không có quyền' });
  if (p === '/api/cloud') { // owner: codes for the online song inbox (kept on this Mac only — never published)
    if (req.method === 'POST') { const b = JSON.parse((await readBody(req)).toString() || '{}'); share.cloud = { ...(share.cloud || {}), ...b }; await saveShare(); }
    return send(res, 200, share.cloud || {});
  }
  if (p === '/api/share') { // owner: invite link for editors (+ optional internet link through a Cloudflare quick tunnel)
    if (req.method === 'POST') {
      const { action } = JSON.parse((await readBody(req)).toString() || '{}');
      if (action === 'on') { if (!share.key) share.key = newKey(); share.on = true; }
      if (action === 'off') { share.on = false; stopTunnel(); }
      if (action === 'renew') { share.key = newKey(); share.on = true; }
      if (action === 'tunnel') await startTunnel();
      if (action === 'tunnel-stop') stopTunnel();
      await saveShare();
    }
    return send(res, 200, { on: share.on, key: share.on ? share.key : '', lan: lanUrls().map(u => u.replace(/\/app\/$/, '/')), tunnel: tunnel.url, tunnelErr: tunnel.err, cloudflared: tools.cloudflared });
  }
  if (p === '/api/status') {
    let git = null;
    if (tools.git) {
      try {
        const [{ stdout: branch }, { stdout: remote }, { stdout: dirty }] = await Promise.all([
          run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT }),
          run('git', ['remote', 'get-url', 'origin'], { cwd: ROOT }).catch(() => ({ stdout: '' })),
          run('git', ['status', '--porcelain', '--', 'public'], { cwd: ROOT }),
        ]);
        git = { branch: branch.trim(), remote: remote.trim(), changes: dirty.split('\n').filter(Boolean).length };
      } catch { git = null; }
    }
    return send(res, 200, { converter: tools.afconvert ? 'afconvert' : tools.ffmpeg ? 'ffmpeg' : null, git, lan: lanUrls(), update: { behind: upd.behind } });
  }
  if (p === '/api/library' && req.method === 'GET') {
    const since = url.searchParams.get('since');
    if (since != null) { // polling: only songs changed after `since` (whole library if the server restarted meanwhile)
      const lib = await readLibrary(); const [boot, ns] = since.split('.'); const n = +ns;
      if (boot !== BOOT || !(n >= 0) || n > seq) return send(res, 200, { seq: BOOT + '.' + seq, reset: true });
      return send(res, 200, { seq: BOOT + '.' + seq, songs: lib.songs.filter(s => (songSeq.get(s.id) || 0) > n), deleted: [...goneSeq].filter(([, v]) => v > n).map(([k]) => k) });
    }
    const lib = await readLibrary();
    const body = JSON.stringify({ ...lib, seq: BOOT + '.' + seq });
    // editors through the internet link / Wi-Fi: a big library goes gzipped (not worth it on this Mac itself)
    if (role === 'editor' && body.length > 2e5 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      const gz = await promisify(zlib.gzip)(body, { level: 5 });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' }); return res.end(gz);
    }
    return send(res, 200, body);
  }
  if (p === '/api/media-check') { // track files present on this Mac?
    const lib = await readLibrary(); const out = {};
    for (const s of lib.songs) for (const [k, t] of Object.entries(s.tracks || {})) { try { const st = await fsp.stat(path.join(MEDIA, s.id, t.file)); out[s.id + '/' + k] = st.size; } catch { out[s.id + '/' + k] = 0; } }
    return send(res, 200, { dir: MEDIA, files: out });
  }
  if (p === '/api/library' && req.method === 'PUT') {
    const incoming = JSON.parse((await readBody(req)).toString('utf8'));
    if (incoming.patch) return send(res, 200, await locked(() => applyPatch(incoming, role)));
    // whole library (older Admin page still open): same merge as before
    const saved = await locked(async () => { const lib = await libSave(mergeLibrary(await readLibrary(), incoming, role)); bump(lib.songs.map(s => s.id)); return lib; });
    return send(res, 200, saved);
  }
  if (p === '/api/new-id') {
    const lib = await readLibrary(); const base = slugify(url.searchParams.get('title'));
    const kind = url.searchParams.get('kind');
    const taken = new Set((kind === 'setlist' ? lib.setlists : lib.songs).map(s => s.id));
    let id = base, n = 2; while (taken.has(id) || (kind !== 'setlist' && fs.existsSync(path.join(CONTENT, 'songs', id)))) id = `${base}-${n++}`;
    return send(res, 200, { id });
  }
  if (p === '/api/upload' && req.method === 'PUT') {
    const q = url.searchParams;
    const songId = slugify(q.get('song')); const kind = q.get('kind');
    const orig = path.basename(q.get('filename') || 'file');
    const ext = path.extname(orig).toLowerCase();
    const isTrack = kind === 'backing' || kind === 'count';
    const dir = isTrack ? path.join(MEDIA, songId) : path.join(CONTENT, 'songs', songId, kind === 'stem' ? 'stems' : 'sheets');
    if (kind !== 'score') await fsp.mkdir(dir, { recursive: true });
    const tmp = path.join(os.tmpdir(), `br-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
    await new Promise((ok, no) => { const w = fs.createWriteStream(tmp); req.pipe(w); w.on('finish', ok); w.on('error', no); req.on('error', no); });
    try {
      if (kind === 'score') {
        const sdir = path.join(CONTENT, 'songs', songId, 'scores'); await fsp.mkdir(sdir, { recursive: true });
        const name = slugify(q.get('name') || 'score') + '.json';
        JSON.parse(await fsp.readFile(tmp, 'utf8')); // validate
        await fsp.copyFile(tmp, path.join(sdir, name)); await fsp.unlink(tmp);
        return send(res, 200, { file: `songs/${songId}/scores/${name}`, type: 'score' });
      }
      if (kind === 'sheet') {
        if (!['.pdf', '.png', '.jpg', '.jpeg', '.webp'].includes(ext)) throw new Error('Sheet chỉ nhận PDF, PNG, JPG, WEBP');
        const name = `${Date.now().toString(36)}-${slugify(path.basename(orig, ext))}${ext === '.jpeg' ? '.jpg' : ext}`;
        await fsp.rename(tmp, path.join(dir, name)).catch(async () => { await fsp.copyFile(tmp, path.join(dir, name)); await fsp.unlink(tmp); });
        return send(res, 200, { file: `songs/${songId}/sheets/${name}`, type: ext === '.pdf' ? 'pdf' : 'image' });
      }
      if (isTrack) { // giữ nguyên file gốc — không nén, không đổi sample rate
        const ok = ['.wav', '.flac', '.mp3', '.m4a', '.aac', '.aif', '.aiff', '.caf'];
        if (!ok.includes(ext)) throw new Error('Nhận WAV, AIFF, FLAC, MP3, M4A');
        for (const f of await fsp.readdir(dir)) if (path.parse(f).name === kind) await fsp.unlink(path.join(dir, f));
        let outExt = ext, note = '';
        if (['.aif', '.aiff', '.caf'].includes(ext)) {
          const info = await probeAudio(tmp);
          if (!await toWavLossless(tmp, path.join(dir, kind + '.wav'), info)) throw new Error('Chrome không đọc được AIFF/CAF — hãy xuất WAV (cần afconvert hoặc ffmpeg để tự chuyển)');
          await fsp.unlink(tmp); outExt = '.wav'; note = 'AIFF → WAV cùng bit depth (không mất chất lượng)';
        } else await fsp.rename(tmp, path.join(dir, kind + ext)).catch(async () => { await fsp.copyFile(tmp, path.join(dir, kind + ext)); await fsp.unlink(tmp); });
        const info = await probeAudio(path.join(dir, kind + outExt));
        if (info.pcm === false) throw new Error('WAV dạng nén lạ, hãy xuất PCM');
        if (['.mp3', '.m4a', '.aac'].includes(ext)) note = 'File nén (' + ext.slice(1).toUpperCase() + ') — nên dùng WAV để chất lượng cao nhất';
        return send(res, 200, { track: { file: kind + outExt, name: orig, fmt: info.fmt, sr: info.sr, ch: info.ch, bits: info.bits, dur: Math.round(info.dur * 1000) / 1000, size: info.size, v: Date.now().toString(36) }, note });
      }
      // stem
      const stemName = slugify(q.get('name') || 'others');
      const mono = q.get('mono') !== '0'; const kbps = Math.max(64, Math.min(256, +q.get('kbps') || 128));
      for (const f of await fsp.readdir(dir)) if (path.parse(f).name === stemName) await fsp.unlink(path.join(dir, f));
      let outName, note = '';
      const compressed = ['.m4a', '.mp3', '.aac'].includes(ext);
      if (!compressed && await toAac(tmp, path.join(dir, stemName + '.m4a'), { mono, kbps })) { outName = stemName + '.m4a'; await fsp.unlink(tmp); note = `AAC ${kbps}k${mono ? ' mono' : ''}`; }
      else { outName = stemName + ext; await fsp.rename(tmp, path.join(dir, outName)).catch(async () => { await fsp.copyFile(tmp, path.join(dir, outName)); await fsp.unlink(tmp); }); if (!compressed) note = 'Chưa nén (không có afconvert/ffmpeg) — file sẽ nặng'; }
      const abs = path.join(dir, outName);
      const duration = (await probeDuration(abs)) || +q.get('duration') || 0;
      const size = (await fsp.stat(abs)).size;
      return send(res, 200, { file: `songs/${songId}/stems/${outName}`, duration, size, note });
    } catch (e) {
      fsp.unlink(tmp).catch(() => {});
      return send(res, 400, { error: e.message });
    }
  }
  if (p === '/api/delete-file' && req.method === 'POST') {
    const { file } = JSON.parse((await readBody(req)).toString());
    const abs = file.startsWith('media/') ? inside(MEDIA, file.slice(6)) : inside(path.join(CONTENT, 'songs'), file.replace(/^songs\//, ''));
    if (abs) await fsp.unlink(abs).catch(() => {});
    return send(res, 200, { ok: true });
  }
  if (p === '/api/delete-song' && req.method === 'POST') {
    const { id } = JSON.parse((await readBody(req)).toString());
    deletedIds.add(slugify(id)); editorTouched.delete(slugify(id));
    const abs = inside(path.join(CONTENT, 'songs'), slugify(id));
    if (abs) await fsp.rm(abs, { recursive: true, force: true });
    const med = inside(MEDIA, slugify(id)); if (med) await fsp.rm(med, { recursive: true, force: true });
    return send(res, 200, { ok: true });
  }
  if (p === '/api/update' && req.method === 'POST') {
    if (!tools.git) return send(res, 200, { ok: false, log: 'Chưa cài git.' });
    upd.busy = true; const log = [];
    try {
      const r = await run('git', ['pull', '--rebase', '--autostash'], { cwd: ROOT, timeout: 120000 });
      log.push((r.stdout + r.stderr).trim());
    } catch (e) { upd.busy = false; return send(res, 200, { ok: false, log: ((e.stdout || '') + (e.stderr || e.message)).trim() }); }
    send(res, 200, { ok: true, log: log.join('\n') });
    // restart with the new code: a fresh process takes over the same port, this one exits
    setTimeout(() => {
      server.close(); stopTunnel?.();
      setTimeout(() => process.exit(75), 300); // the supervisor starts the new code on the same port
    }, 300);
    return;
  }
  if (p === '/api/publish' && req.method === 'POST') {
    const { message } = JSON.parse((await readBody(req)).toString() || '{}');
    const log = [];
    const sh = async (args) => { log.push('$ git ' + args.join(' ')); try { const { stdout, stderr } = await run('git', args, { cwd: ROOT, maxBuffer: 1 << 24 }); log.push((stdout + stderr).trim()); return true; } catch (e) { log.push((e.stdout || '') + (e.stderr || e.message)); return false; } };
    if (!tools.git) return send(res, 200, { ok: false, log: ['Chưa cài git.'] });
    await locked(async () => libSave(await readLibrary())); // normalizes + hashes; song contents unchanged (no bump for polling)
    await sh(['add', '-A', '--', 'public']);
    const committed = await sh(['commit', '-m', message || `Cập nhật thư viện ${new Date().toLocaleString('vi-VN')}`]);
    const pushed = await sh(['push']);
    return send(res, 200, { ok: pushed, committed, log });
  }
  send(res, 404, { error: 'not found' });
}

function lanUrls() {
  return Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => `http://${i.address}:${PORT}/app/`);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
    if (url.pathname.startsWith('/app/content/')) return await serveStatic(res, CONTENT, url.pathname.slice(13), req);
    if (url.pathname.startsWith('/app/')) return await serveStatic(res, PUB, url.pathname.slice(5), req);
    if (url.pathname.startsWith('/content/')) return await serveStatic(res, CONTENT, url.pathname.slice(9), req);
    const role = roleOf(req, url);
    if (url.pathname === '/supabase/setup.sql') return role === 'owner' ? await serveStatic(res, path.join(ROOT, 'supabase'), 'setup.sql', req) : send(res, 403, 'forbidden', 'text/plain');
    if (url.pathname.startsWith('/media/')) return role === 'owner' ? await serveStatic(res, MEDIA, url.pathname.slice(7), req) : send(res, 403, 'forbidden', 'text/plain');
    if (role === 'none') { res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<meta name="viewport" content="width=device-width"><body style="font-family:-apple-system,sans-serif;padding:40px;color:#0B2545"><h2>BandRoom Admin</h2><p>Trang này cần link mời của Admin.</p><p><a href="/app/">Mở app BandRoom →</a></p>'); }
    if (role === 'editor' && url.searchParams.get('key')) { res.writeHead(302, { 'Set-Cookie': `brkey=${share.key}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`, Location: '/' }); return res.end(); }
    return await serveStatic(res, ADMIN, url.pathname === '/' ? 'index.html' : url.pathname.slice(1), req);
  } catch (e) {
    console.error(e); send(res, 500, { error: e.message });
  }
});
attachLive(server);
// first start after the split publish format: make index.json + song details from library.json
(async () => { try { const lib = await readLibrary(); let idx = null; try { idx = JSON.parse(await fsp.readFile(INDEX, 'utf8')); } catch {}
  if (lib.songs.length && (!idx || idx.version !== lib.version)) { const r = await writeLibrary(lib); console.log(`  index.json: ${lib.songs.length} bài (${r.details} file chi tiết mới)`); } } catch (e) { console.error(e); } })();
let listenTries = 0;
server.on('error', (e) => { if (e.code === 'EADDRINUSE' && process.env.BR_RESTART && listenTries++ < 40) setTimeout(() => server.listen(PORT), 250); else { console.error(e.message); process.exit(1); } });
server.listen(PORT, () => {
  console.log(`\n  BandRoom Admin:  http://localhost:${PORT}`);
  console.log(`  Xem app thử:     http://localhost:${PORT}/app/`);
  for (const u of lanUrls()) console.log(`  Từ điện thoại cùng Wi-Fi: ${u}   (Live Sync: ${u}#/sync)`);
  console.log(`  Nén audio: ${tools.afconvert ? 'afconvert (macOS)' : tools.ffmpeg ? 'ffmpeg' : 'KHÔNG có — nên cài ffmpeg hoặc dùng macOS'}\n`);
  if (process.argv.includes('--open')) spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [`http://localhost:${PORT}`], { stdio: 'ignore', detached: true }).unref();
});
