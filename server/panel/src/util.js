'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const DATA = process.env.DATA_DIR || '/data';
const P = {
  data: DATA,
  server: path.join(DATA, 'server'),          // live server dir (cwd of Minecraft)
  neoforge: path.join(DATA, 'neoforge'),      // installed NeoForge versions: neoforge/<ver>/libraries
  state: path.join(DATA, 'state'),            // panel state (json)
  staging: path.join(DATA, 'staging'),        // update candidates
  releases: path.join(DATA, 'releases'),      // previous mod sets (rollback)
  backups: path.join(DATA, 'backups'),        // world backups
  cache: path.join(DATA, 'cache'),            // jars/<sha1>.jar, scan/<sha1>.json
};
for (const d of Object.values(P)) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(path.join(P.cache, 'jars'), { recursive: true });
fs.mkdirSync(path.join(P.cache, 'scan'), { recursive: true });

const REPO = process.env.PACK_REPO || 'mathiassol/create-infinity';
const BRANCH = process.env.PACK_BRANCH || 'master';
const UA = 'create-infinity-server-panel/1.0';

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}
const statePath = (name) => path.join(P.state, name);

function log(...a) { console.log(new Date().toISOString(), ...a); }

// Run a command, resolve {code, out}. onLine gets every output line.
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...(opts.env || {}) } });
    let out = '';
    let buf = '';
    const onData = (d) => {
      const s = d.toString();
      out += s;
      if (out.length > 2e6) out = out.slice(-1e6);
      if (opts.onLine) {
        buf += s;
        const lines = buf.split(/\r?\n/);
        buf = lines.pop();
        lines.forEach(opts.onLine);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => resolve({ code: -1, out: String(e) }));
    child.on('close', (code) => { if (opts.onLine && buf) opts.onLine(buf); resolve({ code, out }); });
  });
}

async function fetchJson(url, headers = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, ...headers } });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.json();
}

// Download url to dest, verifying sha1 (if given). Atomic.
async function download(url, dest, sha1) {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
  if (!r.ok) throw new Error(`download ${url} -> HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const got = crypto.createHash('sha1').update(buf).digest('hex');
  if (sha1 && got.toLowerCase() !== sha1.toLowerCase()) throw new Error(`hash mismatch for ${url}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest + '.part', buf);
  fs.renameSync(dest + '.part', dest);
  return got;
}

function sha1File(file) {
  return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
}

// Hash every file under dir: { 'rel/path': sha1 }
function hashTree(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  const st = fs.statSync(dir);
  if (st.isFile()) { out[''] = sha1File(dir); return out; }
  (function walk(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(full, r); else if (e.isFile()) out[r] = sha1File(full);
    }
  })(dir, '');
  return out;
}

function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }

function copyTree(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.cpSync(src, dest, { recursive: true, dereference: true });
}

// Hard-link when possible (same volume, no extra disk), else copy.
function linkOrCopy(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try { fs.linkSync(src, dest); } catch { fs.copyFileSync(src, dest); }
}

function dirSize(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  (function walk(d) {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      try {
        if (e.isDirectory()) walk(full);
        else if (e.isFile()) total += fs.statSync(full).size;
      } catch { /* file vanished */ }
    }
  })(dir);
  return total;
}

function parseMem(s) { // "10G" -> MB
  const m = /^(\d+(?:\.\d+)?)\s*([GM])?/i.exec(String(s || ''));
  if (!m) return 0;
  return Math.round(parseFloat(m[1]) * ((m[2] || 'M').toUpperCase() === 'G' ? 1024 : 1));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Limit concurrency of async fn over items.
async function pool(items, n, fn) {
  const results = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; results[k] = await fn(items[k], k); }
  }));
  return results;
}

module.exports = {
  P, REPO, BRANCH, UA, readJson, writeJson, statePath, log, run, fetchJson, download, sha1File,
  hashTree, rmrf, copyTree, linkOrCopy, dirSize, parseMem, sleep, pool,
};
