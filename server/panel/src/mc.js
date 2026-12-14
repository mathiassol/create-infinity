'use strict';
// Runs the Minecraft server: install NeoForge, start/stop, console, stats, crash handling.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { P, readJson, writeJson, statePath, log, run, download, sleep, parseMem } = require('./util');
const { Rcon, clean } = require('./rcon');

const RCON_PORT = 25575;
const GAME_PORT = 25565;
const CONSOLE_LOG = path.join(P.server, 'logs', 'console.log');

function secrets() {
  const file = statePath('secrets.json');
  let s = readJson(file, null);
  if (!s) {
    s = { rconPassword: crypto.randomBytes(24).toString('hex'), sessionKey: crypto.randomBytes(32).toString('hex') };
    writeJson(file, s);
  }
  return s;
}

// ---- NeoForge ---------------------------------------------------------------------------------
function neoforgeArgsFile(ver) { return `libraries/net/neoforged/neoforge/${ver}/unix_args.txt`; }
function neoforgeInstalled(ver) { return fs.existsSync(path.join(P.neoforge, ver, neoforgeArgsFile(ver))); }

async function ensureNeoForge(ver, say = log) {
  if (neoforgeInstalled(ver)) return;
  const dir = path.join(P.neoforge, ver);
  const installer = path.join(P.cache, `neoforge-${ver}-installer.jar`);
  say(`Downloading NeoForge ${ver} installer`);
  await download(`https://maven.neoforged.net/releases/net/neoforged/neoforge/${ver}/neoforge-${ver}-installer.jar`, installer);
  fs.mkdirSync(dir, { recursive: true });
  say(`Installing NeoForge ${ver} (takes a minute)`);
  const r = await run('java', ['-jar', installer, '--installServer', dir], { cwd: dir });
  if (r.code !== 0 || !neoforgeInstalled(ver)) throw new Error('NeoForge install failed:\n' + r.out.slice(-3000));
  say(`NeoForge ${ver} installed`);
}

// Point <dir>/libraries at the shared NeoForge install.
function linkLibraries(dir, ver) {
  const link = path.join(dir, 'libraries');
  try { fs.rmSync(link, { recursive: true, force: true }); } catch { /* none */ }
  fs.symlinkSync(path.join(P.neoforge, ver, 'libraries'), link, 'dir');
}

const G1 = ['-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200', '-XX:+UnlockExperimentalVMOptions',
  '-XX:+DisableExplicitGC', '-XX:G1NewSizePercent=30', '-XX:G1MaxNewSizePercent=40', '-XX:G1HeapRegionSize=8M',
  '-XX:G1ReservePercent=20', '-XX:G1HeapWastePercent=5', '-XX:G1MixedGCCountTarget=4', '-XX:InitiatingHeapOccupancyPercent=15',
  '-XX:G1MixedGCLiveThresholdPercent=90', '-XX:G1RSetUpdatingPauseTimePercent=5', '-XX:SurvivorRatio=32',
  '-XX:+PerfDisableSharedMem', '-XX:MaxTenuringThreshold=1'];

function writeJvmArgs(dir, memMB, extra = []) {
  fs.writeFileSync(path.join(dir, 'user_jvm_args.txt'),
    [`-Xms${memMB}M`, `-Xmx${memMB}M`, ...G1, ...extra].join('\n') + '\n');
}

// Merge key=values into server.properties. `force` keys always win, `defaults` only fill gaps.
function writeProperties(dir, defaults, force) {
  const file = path.join(dir, 'server.properties');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : ['#Minecraft server properties'];
  const seen = new Set();
  const fmt = (v) => (typeof v === 'boolean' ? String(v) : String(v));
  const out = lines.map((l) => {
    const m = /^([^#=\s][^=]*)=(.*)$/.exec(l);
    if (!m) return l;
    seen.add(m[1]);
    if (m[1] in force) return `${m[1]}=${fmt(force[m[1]])}`;
    return l;
  });
  for (const [k, v] of Object.entries({ ...defaults, ...force })) if (!seen.has(k)) out.push(`${k}=${fmt(v)}`);
  fs.writeFileSync(file, out.filter((l, i) => l !== '' || i < out.length - 1).join('\n') + '\n');
}

function readProperties(dir) {
  const out = {};
  try {
    for (const l of fs.readFileSync(path.join(dir, 'server.properties'), 'utf8').split(/\r?\n/)) {
      const m = /^([^#=\s][^=]*)=(.*)$/.exec(l); if (m) out[m[1]] = m[2];
    }
  } catch { /* none yet */ }
  return out;
}

// ---- process helpers ---------------------------------------------------------------------------
function procAlive(pid) {
  if (!pid) return false;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);
    return state !== 'Z' && state !== 'X';
  } catch { return false; }
}
function procCmd(pid) { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' '); } catch { return ''; } }
function procStats(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const cpuTicks = Number(f[11]) + Number(f[12]);
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const rss = Number((/VmRSS:\s+(\d+)/.exec(status) || [])[1] || 0) * 1024;
    return { cpuTicks, rss };
  } catch { return null; }
}
function killGroup(pid, sig) {
  try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch { /* gone */ } }
}
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

// ---- the server ------------------------------------------------------------------------------
class Server {
  constructor() {
    this.state = 'stopped'; // stopped | starting | running | stopping | crashed
    this.pid = null;
    this.startedAt = null;
    this.lines = []; this.seq = 0;
    this.players = []; this.maxPlayers = 0; this.tps = null; this.mspt = null;
    this.cpu = 0; this.rss = 0; this._lastCpu = null;
    this.crashes = []; this.lastCrash = null;
    this.rcon = null;
    this.busy = null; // name of a running operation that owns the server (update/backup/...)
    this._logOffset = 0; this._logPartial = '';
    this._stopWanted = false;
  }

  settings() { return readJson(statePath('settings.json'), {}); }
  current() { return readJson(statePath('current.json'), null); }

  push(text, kind = 'log') {
    for (const raw of String(text).split(/\r?\n/)) {
      if (raw === '' && kind === 'log') continue;
      this.lines.push({ n: ++this.seq, t: stripAnsi(raw), k: kind });
    }
    if (this.lines.length > 3000) this.lines.splice(0, this.lines.length - 3000);
  }
  panelMsg(text) { this.push('[panel] ' + text, 'panel'); log(text); }

  // Re-attach to a Minecraft that kept running while the panel restarted.
  adopt() {
    const saved = readJson(statePath('mc.json'), {});
    if (saved.pid && procAlive(saved.pid) && procCmd(saved.pid).includes('neoforge')) {
      this.pid = saved.pid; this.startedAt = saved.startedAt;
      try {
        const size = fs.statSync(CONSOLE_LOG).size;
        const fd = fs.openSync(CONSOLE_LOG, 'r');
        const len = Math.min(size, 256 * 1024);
        const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, size - len); fs.closeSync(fd);
        const text = b.toString('utf8');
        this.push(text.slice(text.indexOf('\n') + 1));
        this._logOffset = size;
        this.state = /Done \(\d+[.,]\d+s\)!/.test(text) || saved.ready ? 'running' : 'starting';
      } catch { this.state = 'running'; }
      this.panelMsg(`re-attached to running server (pid ${this.pid})`);
    }
    setInterval(() => this._tick().catch((e) => log('tick', e.message)), 1000);
    setInterval(() => this._poll().catch(() => {}), 10000);
  }

  _readLog() {
    let size;
    try { size = fs.statSync(CONSOLE_LOG).size; } catch { return; }
    if (size < this._logOffset) { this._logOffset = 0; this._logPartial = ''; }
    if (size === this._logOffset) return;
    const fd = fs.openSync(CONSOLE_LOG, 'r');
    const len = Math.min(size - this._logOffset, 4 * 1024 * 1024);
    const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, this._logOffset); fs.closeSync(fd);
    this._logOffset += len;
    const text = this._logPartial + b.toString('utf8');
    const parts = text.split('\n'); this._logPartial = parts.pop();
    for (const l of parts) {
      this.push(l);
      if (this.state === 'starting' && /Done \(\d+[.,]\d+s\)!/.test(l)) {
        this.state = 'running';
        writeJson(statePath('mc.json'), { pid: this.pid, startedAt: this.startedAt, ready: true });
        this.panelMsg('server is ready');
      }
    }
  }

  async _tick() {
    this._readLog();
    if (!this.pid) return;
    if (procAlive(this.pid)) {
      const s = procStats(this.pid);
      if (s) {
        const now = Date.now();
        if (this._lastCpu) this.cpu = ((s.cpuTicks - this._lastCpu.ticks) / 100) / ((now - this._lastCpu.t) / 1000);
        this._lastCpu = { ticks: s.cpuTicks, t: now };
        this.rss = s.rss;
      }
      return;
    }
    // process is gone
    this._readLog();
    const wanted = this._stopWanted || this.state === 'stopping';
    this.pid = null; this._lastCpu = null; this.cpu = 0; this.rss = 0; this.players = []; this.tps = null; this.mspt = null;
    if (this.rcon) { this.rcon.close(); this.rcon = null; }
    writeJson(statePath('mc.json'), {});
    if (wanted) { this.state = 'stopped'; this.panelMsg('server stopped'); return; }
    this.state = 'crashed';
    this.lastCrash = { at: new Date().toISOString(), report: this._latestCrashReport() };
    this.crashes = this.crashes.filter((t) => Date.now() - t < 15 * 60e3).concat(Date.now());
    this.panelMsg('server stopped unexpectedly (crash)');
    if (this.settings().autoRestart !== false && this.crashes.length <= 3 && !this.busy) {
      this.panelMsg(`auto-restarting (${this.crashes.length}/3 in 15 min)`);
      setTimeout(() => this.start().catch((e) => this.panelMsg('auto-restart failed: ' + e.message)), 5000);
    } else if (this.crashes.length > 3) {
      this.panelMsg('crashed too often - not restarting automatically. Check the console and crash report.');
    }
  }

  _latestCrashReport() {
    const dir = path.join(P.server, 'crash-reports');
    try {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.txt'))
        .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      if (files[0] && Date.now() - files[0].t < 10 * 60e3) {
        return { file: files[0].f, text: fs.readFileSync(path.join(dir, files[0].f), 'utf8').slice(0, 20000) };
      }
    } catch { /* none */ }
    return null;
  }

  async _poll() {
    if (this.state !== 'running') return;
    try {
      const list = clean(await this.command('list', true));
      const m = /There are (\d+) of a max of (\d+) players online:?\s*(.*)/i.exec(list);
      if (m) { this.maxPlayers = Number(m[2]); this.players = m[3].split(',').map((s) => s.trim()).filter(Boolean); }
    } catch { /* not ready */ }
    if (!this._tpsAt || Date.now() - this._tpsAt > 30000) {
      this._tpsAt = Date.now();
      try {
        const out = clean(await this.command('neoforge tps', true));
        const line = out.split('\n').find((l) => /overall/i.test(l)) || out;
        const a = /([\d.]+)\s*TPS\s*\(([\d.]+)\s*ms/i.exec(line);
        const b = /Mean tick time:\s*([\d.]+)\s*ms.*Mean TPS:\s*([\d.]+)/i.exec(line);
        if (a) { this.tps = Number(a[1]); this.mspt = Number(a[2]); } else if (b) { this.mspt = Number(b[1]); this.tps = Number(b[2]); }
      } catch { /* ignore */ }
    }
  }

  async command(cmd, quiet = false, timeoutMs = 20000) {
    if (!this.pid || (this.state !== 'running' && this.state !== 'stopping')) throw new Error('server is not running');
    if (!this.rcon) this.rcon = new Rcon('127.0.0.1', RCON_PORT, secrets().rconPassword);
    try {
      const out = await this.rcon.command(cmd, timeoutMs);
      if (!quiet) { this.push('> ' + cmd, 'cmd'); if (out) this.push(clean(out), 'out'); }
      return out;
    } catch (e) {
      if (this.rcon) { this.rcon.close(); this.rcon = null; }
      throw e;
    }
  }

  prepare(serverCfg) {
    const cur = this.current();
    if (!cur) throw new Error('The pack is not installed yet - run Update first.');
    const cfg = serverCfg || cur.serverConfig || {};
    fs.mkdirSync(path.join(P.server, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(P.server, 'eula.txt'), 'eula=true\n');
    linkLibraries(P.server, cur.loader);
    writeJvmArgs(P.server, parseMem(this.settings().memory || cfg.memory || '10G'), ['-XX:+AlwaysPreTouch']);
    writeProperties(P.server, { ...(cfg.properties || {}) }, {
      'server-port': GAME_PORT, 'enable-rcon': true, 'rcon.port': RCON_PORT, 'rcon.password': secrets().rconPassword,
      'broadcast-rcon-to-ops': false, 'enable-query': false,
    });
    this._applyVoiceHost();
    return cur;
  }

  // Simple Voice Chat must advertise the public address when the public UDP port differs.
  _applyVoiceHost() {
    const host = process.env.VOICE_HOST;
    const file = path.join(P.server, 'config', 'voicechat', 'voicechat-server.properties');
    if (!host || !fs.existsSync(file)) return;
    const text = fs.readFileSync(file, 'utf8');
    const next = /^voice_host=.*$/m.test(text) ? text.replace(/^voice_host=.*$/m, `voice_host=${host}`) : text + `\nvoice_host=${host}\n`;
    if (next !== text) fs.writeFileSync(file, next);
  }

  async start() {
    if (this.pid && procAlive(this.pid)) return;
    const cur = this.prepare();
    fs.writeFileSync(CONSOLE_LOG, '');
    this._logOffset = 0; this._logPartial = '';
    const out = fs.openSync(CONSOLE_LOG, 'a');
    const child = spawn('java', ['@user_jvm_args.txt', '@' + neoforgeArgsFile(cur.loader), 'nogui'], {
      cwd: P.server, detached: true, stdio: ['ignore', out, out],
    });
    fs.closeSync(out);
    child.unref();
    child.on('error', (e) => this.panelMsg('failed to start java: ' + e.message));
    this.pid = child.pid; this.startedAt = new Date().toISOString(); this.state = 'starting'; this._stopWanted = false;
    writeJson(statePath('mc.json'), { pid: this.pid, startedAt: this.startedAt });
    this.panelMsg(`starting server (pid ${this.pid})`);
  }

  async stop(timeoutMs = 180000) {
    if (!this.pid || !procAlive(this.pid)) { this.state = 'stopped'; return; }
    this._stopWanted = true; this.state = 'stopping';
    this.panelMsg('stopping server');
    try { await this.command('stop', true); } catch { killGroup(this.pid, 'SIGTERM'); }
    const t = Date.now();
    while (this.pid && procAlive(this.pid) && Date.now() - t < timeoutMs) await sleep(500);
    if (this.pid && procAlive(this.pid)) { this.panelMsg('server did not stop in time - killing it'); killGroup(this.pid, 'SIGKILL'); }
    while (this.pid) await sleep(250); // _tick clears pid
  }

  async restart() { await this.stop(); await this.start(); }
  kill() { if (this.pid) { this._stopWanted = true; killGroup(this.pid, 'SIGKILL'); } }

  // Save the world and keep saving off while fn runs (for consistent backups).
  async withSaveOff(fn) {
    if (this.state !== 'running') return fn();
    await this.command('save-off', true);
    try { await this.command('save-all flush', true, 300000); await sleep(1500); return await fn(); }
    finally {
      // never leave autosave off: retry on a fresh connection
      for (let i = 0; i < 5; i++) {
        try { await this.command('save-on', true); break; } catch {
          if (this.state !== 'running') break;
          await sleep(2000);
        }
      }
    }
  }

  status() {
    return {
      state: this.state, pid: this.pid, startedAt: this.startedAt, players: this.players, maxPlayers: this.maxPlayers,
      tps: this.tps, mspt: this.mspt, cpu: this.cpu, rss: this.rss, busy: this.busy, lastCrash: this.lastCrash,
      address: process.env.GAME_ADDRESS || null,
    };
  }
}

module.exports = {
  Server, secrets, ensureNeoForge, linkLibraries, writeJvmArgs, writeProperties, readProperties,
  neoforgeArgsFile, procAlive, killGroup, CONSOLE_LOG,
};
