'use strict';
// Create Infinity server panel: a small web dashboard that runs and updates the Minecraft server.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { P, readJson, writeJson, statePath, log, dirSize } = require('./util');
const { Server, secrets, readProperties } = require('./mc');
const { Updater } = require('./update');
const backup = require('./backup');

const PORT = Number(process.env.PANEL_PORT || 8080);
const PASSWORD = process.env.PANEL_PASSWORD || '';
const PUBLIC = path.join(__dirname, '..', 'public');

fs.writeFileSync(statePath('panel.pid'), String(process.pid));
const mc = new Server();
mc.adopt();
const updater = new Updater(mc);

// ---- auth -------------------------------------------------------------------------------------
const key = Buffer.from(secrets().sessionKey, 'hex');
const sign = (v) => crypto.createHmac('sha256', key).update(v).digest('base64url');
function makeToken() { const exp = String(Date.now() + 30 * 86400e3); return `${exp}.${sign(exp)}`; }
function validToken(t) {
  if (!t) return false;
  const [exp, sig] = t.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const want = sign(exp);
  return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}
function cookie(req, name) {
  const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]+)').exec(req.headers.cookie || '');
  return m ? decodeURIComponent(m[1]) : null;
}
const attempts = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const a = (attempts.get(ip) || []).filter((t) => now - t < 10 * 60e3);
  attempts.set(ip, a);
  return a.length >= 10;
}

// ---- helpers ------------------------------------------------------------------------------------
function send(res, code, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': typeof body === 'object' && !Buffer.isBuffer(body) ? 'application/json' : 'text/plain', 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}
function body(req) {
  return new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { resolve({}); } });
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const validName = (n) => /^[A-Za-z0-9_]{3,16}$/.test(n || '');

let cachedSizes = { at: 0, world: 0, backups: 0 };
function sizes() {
  if (Date.now() - cachedSizes.at > 60e3) {
    cachedSizes = { at: Date.now(), world: dirSize(path.join(P.server, 'world')), backups: dirSize(P.backups) };
  }
  return cachedSizes;
}
function disk() {
  try { const s = fs.statfsSync(P.data); return { total: s.blocks * s.bsize, free: s.bavail * s.bsize }; } catch { return null; }
}
function memLimit() {
  for (const f of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    try { const v = fs.readFileSync(f, 'utf8').trim(); if (/^\d+$/.test(v) && Number(v) < 2 ** 50) return Number(v); } catch { /* next */ }
  }
  return null;
}
function readList(file) { return readJson(path.join(P.server, file), []); }

// Run an operation that owns the server; refuses if another one is running.
async function exclusive(name, fn) {
  if (mc.busy) throw new Error(`busy: ${mc.busy} is running`);
  mc.busy = name;
  try { return await fn(); } finally { mc.busy = null; }
}

// ---- routes ---------------------------------------------------------------------------------------
const routes = {
  'GET /api/status': async () => {
    const props = readProperties(P.server);
    const s = sizes();
    return {
      server: mc.status(), update: updater.status(), memLimit: memLimit(),
      memXmx: (mc.current() && (mc.settings().memory || (mc.current().serverConfig || {}).memory)) || null,
      disk: disk(), worldSize: s.world, backupsSize: s.backups,
      properties: { motd: props.motd, difficulty: props.difficulty, maxPlayers: props['max-players'], whitelist: props['white-list'], viewDistance: props['view-distance'] },
      settings: mc.settings(),
    };
  },
  'GET /api/console': async (req, q) => {
    const after = Number(q.get('after') || 0);
    return { lines: mc.lines.filter((l) => l.n > after).slice(-1000), seq: mc.seq };
  },
  'POST /api/console': async (req, q, b) => {
    const cmd = String(b.command || '').replace(/^\//, '').trim();
    if (!cmd) throw new Error('empty command');
    return { output: await mc.command(cmd) };
  },
  'POST /api/server/start': async () => { await exclusive('start', () => mc.start()); return {}; },
  'POST /api/server/stop': async () => { await exclusive('stop', () => mc.stop()); return {}; },
  'POST /api/server/restart': async () => { await exclusive('restart', () => mc.restart()); return {}; },
  'POST /api/server/kill': async () => { mc.kill(); return {}; },

  'GET /api/players': async () => ({
    online: mc.players, max: mc.maxPlayers,
    whitelist: readList('whitelist.json').map((p) => p.name),
    ops: readList('ops.json').map((p) => p.name),
    banned: readList('banned-players.json').map((p) => p.name),
  }),
  'POST /api/players': async (req, q, b) => {
    const actions = { 'whitelist-add': 'whitelist add', 'whitelist-remove': 'whitelist remove', op: 'op', deop: 'deop', kick: 'kick', ban: 'ban', pardon: 'pardon' };
    if (!actions[b.action]) throw new Error('unknown action');
    if (!validName(b.name)) throw new Error('that is not a valid Minecraft name');
    const out = await mc.command(`${actions[b.action]} ${b.name}`);
    return { output: out };
  },

  'GET /api/backups': async () => ({ backups: backup.list() }),
  'POST /api/backups': async () => ({ name: await exclusive('backup', () => backup.create(mc, 'manual')) }),
  'POST /api/backups/restore': async (req, q, b) => { await exclusive('restore', () => backup.restore(mc, b.name)); return {}; },
  'POST /api/backups/delete': async (req, q, b) => { backup.remove(b.name); return {}; },

  'GET /api/update': async () => ({ ...updater.status(), jobDetail: updater.job, history: updater.history() }),
  'POST /api/update/refresh': async () => ({ latest: await updater.pollLatest() }),
  'POST /api/update/check': async () => { if (mc.busy) throw new Error(`busy: ${mc.busy}`); await updater.check(); return {}; },
  'POST /api/update/approve': async (req, q, b) => { if (mc.busy) throw new Error(`busy: ${mc.busy}`); await updater.approve(!!b.force); return {}; },
  'POST /api/update/cancel': async () => { updater.cancel(); return {}; },
  'POST /api/update/rollback': async () => { if (mc.busy) throw new Error(`busy: ${mc.busy}`); await updater.rollback(); return {}; },
  'POST /api/update/exclude': async (req, q, b) => {
    const s = mc.settings();
    const list = (s.exclude || []).filter((e) => e.key !== b.key);
    if (b.exclude) list.push({ key: String(b.key), title: String(b.title || b.key), reason: 'excluded in the panel (looks client-only)' });
    writeJson(statePath('settings.json'), { ...s, exclude: list });
    return { exclude: list };
  },
  'POST /api/settings': async (req, q, b) => {
    const s = mc.settings();
    if (typeof b.autoRestart === 'boolean') s.autoRestart = b.autoRestart;
    if (typeof b.dailyBackup === 'boolean') s.dailyBackup = b.dailyBackup;
    if (b.memory !== undefined) {
      if (b.memory && !/^\d{1,2}G$/.test(b.memory)) throw new Error('memory must look like 10G');
      s.memory = b.memory || undefined;
    }
    writeJson(statePath('settings.json'), s);
    return s;
  },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  try {
    if (url.pathname === '/api/login' && req.method === 'POST') {
      if (rateLimited(ip)) return send(res, 429, { error: 'too many attempts, wait 10 minutes' });
      const b = await body(req);
      const ok = PASSWORD && typeof b.password === 'string' && b.password.length === PASSWORD.length
        && crypto.timingSafeEqual(Buffer.from(b.password), Buffer.from(PASSWORD));
      if (!ok) { attempts.get(ip).push(Date.now()); return send(res, 401, { error: 'wrong password' }); }
      return send(res, 200, {}, { 'Set-Cookie': `sid=${makeToken()}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${30 * 86400}` });
    }
    if (url.pathname === '/api/logout') return send(res, 200, {}, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0' });

    if (url.pathname.startsWith('/api/')) {
      if (!validToken(cookie(req, 'sid'))) return send(res, 401, { error: 'login required' });
      if (req.method === 'POST' && req.headers['x-panel'] !== '1') return send(res, 403, { error: 'bad request' }); // CSRF guard
      if (url.pathname === '/api/backups/download' && req.method === 'GET') {
        const file = backup.resolve(url.searchParams.get('name'));
        res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${path.basename(file)}"`, 'Content-Length': fs.statSync(file).size });
        return fs.createReadStream(file).pipe(res);
      }
      const h = routes[`${req.method} ${url.pathname}`];
      if (!h) return send(res, 404, { error: 'not found' });
      const b = req.method === 'POST' ? await body(req) : {};
      return send(res, 200, await h(req, url.searchParams, b));
    }

    // static files
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.join(PUBLIC, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, 'not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    send(res, 400, { error: e.message });
  }
});
server.listen(PORT, () => log(`panel listening on :${PORT}${PASSWORD ? '' : ' (WARNING: PANEL_PASSWORD not set, login disabled)'}`));

// ---- schedule: daily backup at 05:00 (pod timezone) --------------------------------------------
let lastDaily = readJson(statePath('daily.json'), {}).date || null;
setInterval(async () => {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  if (now.getHours() !== 5 || lastDaily === today) return;
  if (mc.settings().dailyBackup === false) return;
  if (!fs.existsSync(path.join(P.server, 'world')) || mc.busy) return;
  lastDaily = today; writeJson(statePath('daily.json'), { date: today });
  try { await exclusive('backup', () => backup.create(mc, 'daily')); } catch (e) { mc.panelMsg('daily backup failed: ' + e.message); }
}, 60e3);

// ---- shutdown: pod is stopping -> stop Minecraft cleanly ----------------------------------------
let shuttingDown = false;
async function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${sig}: stopping Minecraft before exit`);
  try { await mc.stop(60000); } catch (e) { log('stop failed', e.message); }
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
// SIGUSR2 = redeploy of the panel only: exit, leave Minecraft running (boot.sh restarts us and we re-attach).
process.on('SIGUSR2', () => { log('SIGUSR2: restarting panel, Minecraft keeps running'); process.exit(0); });
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => log('unhandled', e && e.stack || e));
