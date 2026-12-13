// BandRoom Admin — chạy trên máy của admin: `npm run admin` rồi mở http://localhost:5174
// Không cần thư viện ngoài. Ghi trực tiếp vào public/content/, publish bằng git push.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT, PUB, CONTENT, readLibrary, writeLibrary, rebuild, slugify } from '../tools/library.mjs';
import { attachLive } from './live-server.mjs';

const run = promisify(execFile);
const PORT = +process.env.PORT || 5174;
const ADMIN = path.join(ROOT, 'admin');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.command': 'text/plain',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
  '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac' };

async function which(cmd) { try { await run(process.platform === 'win32' ? 'where' : 'which', [cmd]); return true; } catch { return false; } }
const tools = { afconvert: await which('afconvert'), ffmpeg: await which('ffmpeg'), ffprobe: await which('ffprobe'), afinfo: await which('afinfo'), git: await which('git') };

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

async function libSave(lib) { const r = await rebuild(lib); await writeLibrary(r.lib); return r.lib; }

/* ---------- API ---------- */
async function api(req, res, url) {
  const p = url.pathname;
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
    return send(res, 200, { converter: tools.afconvert ? 'afconvert' : tools.ffmpeg ? 'ffmpeg' : null, git, lan: lanUrls() });
  }
  if (p === '/api/library' && req.method === 'GET') return send(res, 200, await readLibrary());
  if (p === '/api/library' && req.method === 'PUT') {
    const lib = JSON.parse((await readBody(req)).toString('utf8'));
    return send(res, 200, await libSave(lib));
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
    const dir = path.join(CONTENT, 'songs', songId, kind === 'stem' ? 'stems' : 'sheets');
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
    const abs = inside(path.join(CONTENT, 'songs'), file.replace(/^songs\//, ''));
    if (abs) await fsp.unlink(abs).catch(() => {});
    return send(res, 200, { ok: true });
  }
  if (p === '/api/delete-song' && req.method === 'POST') {
    const { id } = JSON.parse((await readBody(req)).toString());
    const abs = inside(path.join(CONTENT, 'songs'), slugify(id));
    if (abs) await fsp.rm(abs, { recursive: true, force: true });
    return send(res, 200, { ok: true });
  }
  if (p === '/api/publish' && req.method === 'POST') {
    const { message } = JSON.parse((await readBody(req)).toString() || '{}');
    const log = [];
    const sh = async (args) => { log.push('$ git ' + args.join(' ')); try { const { stdout, stderr } = await run('git', args, { cwd: ROOT, maxBuffer: 1 << 24 }); log.push((stdout + stderr).trim()); return true; } catch (e) { log.push((e.stdout || '') + (e.stderr || e.message)); return false; } };
    if (!tools.git) return send(res, 200, { ok: false, log: ['Chưa cài git.'] });
    await libSave(await readLibrary());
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
    if (url.pathname.startsWith('/app/')) return await serveStatic(res, PUB, url.pathname.slice(5), req);
    if (url.pathname.startsWith('/content/')) return await serveStatic(res, CONTENT, url.pathname.slice(9), req);
    return await serveStatic(res, ADMIN, url.pathname === '/' ? 'index.html' : url.pathname.slice(1), req);
  } catch (e) {
    console.error(e); send(res, 500, { error: e.message });
  }
});
attachLive(server);
server.listen(PORT, () => {
  console.log(`\n  BandRoom Admin:  http://localhost:${PORT}`);
  console.log(`  Xem app thử:     http://localhost:${PORT}/app/`);
  for (const u of lanUrls()) console.log(`  Từ điện thoại cùng Wi-Fi: ${u}   (Live Sync: ${u}#/sync)`);
  console.log(`  Nén audio: ${tools.afconvert ? 'afconvert (macOS)' : tools.ffmpeg ? 'ffmpeg' : 'KHÔNG có — nên cài ffmpeg hoặc dùng macOS'}\n`);
  if (process.argv.includes('--open')) spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [`http://localhost:${PORT}`], { stdio: 'ignore', detached: true }).unref();
});
