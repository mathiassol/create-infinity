'use strict';
// World backups: tar.gz of the world + player lists. Taken with saving paused so they are consistent.
const fs = require('fs');
const path = require('path');
const { P, run, rmrf, log } = require('./util');

const KEEP = { daily: 7, manual: 10, 'pre-update': 5, 'pre-restore': 3 };
const ITEMS = ['world', 'whitelist.json', 'ops.json', 'banned-players.json', 'banned-ips.json', 'server.properties'];

function list() {
  return fs.readdirSync(P.backups).filter((f) => f.endsWith('.tar.gz')).map((f) => {
    const st = fs.statSync(path.join(P.backups, f));
    const m = /^(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_([a-z-]+)(?:_(.+))?\.tar\.gz$/.exec(f) || [];
    return { name: f, size: st.size, at: st.mtime.toISOString(), kind: m[2] || 'manual', note: m[3] || '' };
  }).sort((a, b) => b.at.localeCompare(a.at));
}

function stamp() {
  const d = new Date();
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}`;
}

async function create(mc, kind = 'manual', note = '') {
  if (!fs.existsSync(path.join(P.server, 'world'))) throw new Error('there is no world to back up yet');
  const safeNote = String(note).replace(/[^A-Za-z0-9.-]/g, '').slice(0, 40);
  const name = `${stamp()}_${kind}${safeNote ? '_' + safeNote : ''}.tar.gz`;
  const dest = path.join(P.backups, name);
  const items = ITEMS.filter((i) => fs.existsSync(path.join(P.server, i)));
  mc.panelMsg(`backup started (${kind})`);
  const r = await mc.withSaveOff(() => run('tar', ['-czf', dest + '.part', '-C', P.server, ...items]));
  if (r.code !== 0 && r.code !== 1) { rmrf(dest + '.part'); throw new Error('backup failed: ' + r.out.slice(-500)); }
  fs.renameSync(dest + '.part', dest);
  prune();
  mc.panelMsg(`backup done: ${name} (${(fs.statSync(dest).size / 1048576).toFixed(0)} MB)`);
  return name;
}

function prune() {
  const all = list();
  for (const [kind, keep] of Object.entries(KEEP)) {
    all.filter((b) => b.kind === kind).slice(keep).forEach((b) => { rmrf(path.join(P.backups, b.name)); log('pruned backup', b.name); });
  }
}

function resolve(name) {
  if (!/^[\w.-]+\.tar\.gz$/.test(name)) throw new Error('bad backup name');
  const file = path.join(P.backups, name);
  if (!fs.existsSync(file)) throw new Error('backup not found');
  return file;
}

// Restore: stop, keep a safety backup of the current world, unpack, start again if it was running.
async function restore(mc, name) {
  const file = resolve(name);
  const wasRunning = mc.state === 'running' || mc.state === 'starting';
  if (fs.existsSync(path.join(P.server, 'world'))) await create(mc, 'pre-restore');
  await mc.stop();
  rmrf(path.join(P.server, 'world'));
  const r = await run('tar', ['-xzf', file, '-C', P.server]);
  if (r.code !== 0) throw new Error('restore failed: ' + r.out.slice(-500));
  mc.panelMsg(`restored ${name}`);
  if (wasRunning) await mc.start();
}

function remove(name) { rmrf(resolve(name)); }

module.exports = { list, create, restore, remove, resolve, prune };
