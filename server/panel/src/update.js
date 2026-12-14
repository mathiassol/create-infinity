'use strict';
// Pack updates: fetch a pack commit, keep only server mods, scan everything, boot-test it on a throwaway
// world, report what would change (especially world generation), and apply only after approval.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const {
  P, REPO, BRANCH, readJson, writeJson, statePath, log, run, fetchJson, download, sha1File, hashTree, rmrf,
  copyTree, linkOrCopy, parseMem, pool,
} = require('./util');
const { scanJar, checkCompat } = require('./scan');
const mcmod = require('./mc');
const backup = require('./backup');

const DEFAULT_CFG = {
  memory: '10G', bootTestMemory: '6G', properties: {}, include: [], kubejs: ['server_scripts', 'startup_scripts', 'data'],
  exclude: [], extraMods: [],
};
const BOOT_TIMEOUT = 25 * 60e3;
const KEEP_RELEASES = 3;

const short = (sha) => (sha ? sha.slice(0, 7) : '-');
const sum = (o) => Object.entries(o).map(([k, v]) => `${v} ${k}`).join(', ');

class Updater {
  constructor(mc) {
    this.mc = mc;
    this.job = readJson(statePath('update.json'), null);
    if (this.job && ['checking', 'applying', 'rolling-back'].includes(this.job.phase)) {
      this.job.phase = 'failed'; this.job.error = 'interrupted by a panel restart';
      this._save();
    }
    this.latest = readJson(statePath('latest.json'), null);
    this._child = null;
    this.pollLatest();
    setInterval(() => this.pollLatest(), 30 * 60e3);
  }

  _save() { writeJson(statePath('update.json'), this.job); }
  say(text) {
    if (!this.job) return;
    this.job.log.push({ t: new Date().toISOString(), text });
    if (this.job.log.length > 400) this.job.log.splice(0, this.job.log.length - 400);
    this._save();
    log('[update]', text);
  }

  async pollLatest() {
    try {
      const c = await fetchJson(`https://api.github.com/repos/${REPO}/commits/${BRANCH}`, { Accept: 'application/vnd.github+json' });
      this.latest = { sha: c.sha, date: c.commit.committer.date, message: c.commit.message.split('\n')[0], checkedAt: new Date().toISOString() };
      writeJson(statePath('latest.json'), this.latest);
    } catch (e) { log('latest check failed:', e.message); }
    return this.latest;
  }

  status() {
    const cur = this.mc.current();
    const applied = cur ? { sha: cur.sha, date: cur.date, message: cur.message, appliedAt: cur.appliedAt, mods: cur.mods.length } : null;
    const j = this.job;
    return {
      applied, latest: this.latest,
      updateAvailable: !!(this.latest && (!applied || this.latest.sha !== applied.sha)),
      canRollback: this._releases().length > 0,
      job: j ? { id: j.id, phase: j.phase, target: j.target, error: j.error, verdict: j.report && j.report.verdict, startedAt: j.startedAt } : null,
    };
  }

  // ---- check -----------------------------------------------------------------------------------
  async check() {
    if (this.job && ['checking', 'applying', 'rolling-back'].includes(this.job.phase)) throw new Error('an update is already in progress');
    if (this.job && this.job.phase === 'ready') this._discardStaging(this.job);
    this.job = { id: Date.now().toString(36), phase: 'checking', startedAt: new Date().toISOString(), log: [], report: null, error: null };
    this._save();
    const job = this.job;
    this._check(job).catch((e) => {
      if (job.phase === 'cancelled') return;
      this.say('FAILED: ' + e.message);
      job.phase = 'failed'; job.error = e.message; this._save();
    });
    return this.job;
  }

  async _check(job) {
    const alive = () => { if (job.phase === 'cancelled' || this.job !== job) throw new Error('cancelled'); };
    const latest = await this.pollLatest();
    alive();
    if (!latest) throw new Error('could not reach GitHub to find the latest pack version');
    const sha = latest.sha;
    this.job.target = latest;
    this.say(`Checking pack version ${short(sha)}: "${latest.message}"`);

    const dir = path.join(P.staging, sha);
    rmrf(dir); fs.mkdirSync(path.join(dir, 'repo'), { recursive: true });
    const tgz = path.join(dir, 'repo.tar.gz');
    await download(`https://codeload.github.com/${REPO}/tar.gz/${sha}`, tgz);
    const ex = await run('tar', ['-xzf', tgz, '-C', path.join(dir, 'repo'), '--strip-components=1']);
    if (ex.code !== 0) throw new Error('could not unpack the pack: ' + ex.out.slice(-300));
    rmrf(tgz);
    const repo = path.join(dir, 'repo');
    const pack = readJson(path.join(repo, 'pack', 'pack.json'), null);
    const manifest = readJson(path.join(repo, 'pack', 'manifest.json'), null);
    if (!pack || !manifest) throw new Error('pack.json / manifest.json missing in that commit');
    const cfg = { ...DEFAULT_CFG, ...readJson(path.join(repo, 'server', 'server.json'), {}) };
    this.job.staging = dir;

    // 1. pick server mods
    const settings = this.mc.settings();
    const userExcl = settings.exclude || [];
    const cfgExcl = (cfg.exclude || []).map((e) => (typeof e === 'string' ? { match: e } : { match: e.slug || e.path || e.title, reason: e.reason }));
    const included = [], excluded = [];
    for (const f of manifest.files) {
      if (!f.path.startsWith('mods/') || !f.path.endsWith('.jar')) continue;
      const m = {
        key: f.projectId || f.slug || f.path.slice(5).replace(/[-_+]?\d[\w.+-]*\.jar$/, '') || f.path,
        title: f.title || path.basename(f.path, '.jar'), slug: f.slug || null, projectId: f.projectId || null,
        version: f.version || null, file: path.basename(f.path), path: f.path, source: f.source, url: f.url, sha1: f.sha1,
      };
      const ce = cfgExcl.find((e) => [m.slug, m.file, m.projectId, m.title].includes(e.match));
      const ue = userExcl.find((e) => e.key === m.key);
      if (f.server === 'unsupported') excluded.push({ ...m, reason: 'client-only (Modrinth says servers do not use it)' });
      else if (ce) excluded.push({ ...m, reason: ce.reason || 'excluded in server/server.json' });
      else if (ue) excluded.push({ ...m, reason: ue.reason || 'excluded in the panel' });
      else included.push(m);
    }
    for (const e of cfg.extraMods || []) {
      included.push({
        key: e.projectId || e.slug, title: e.title, slug: e.slug, projectId: e.projectId, version: e.version,
        file: path.basename(e.path), path: e.path, source: 'modrinth', url: e.url, sha1: e.sha1, extra: true, reason: e.reason,
      });
    }
    this.say(`${included.length} server mods, ${excluded.length} client-only mods left out`);

    // 2. fetch jars (hash-checked, cached by sha1)
    let fetched = 0;
    await pool(included, 6, async (m) => {
      if (m.source === 'repo' || !m.url) {
        const src = path.join(repo, 'pack', 'extra', m.path);
        if (!fs.existsSync(src)) throw new Error(`${m.title}: file ${m.path} is missing from pack/extra`);
        const got = sha1File(src);
        if (m.sha1 && got !== m.sha1.toLowerCase()) throw new Error(`${m.title}: hash mismatch in pack/extra`);
        m.sha1 = got;
        m.jar = path.join(P.cache, 'jars', got + '.jar');
        if (!fs.existsSync(m.jar)) fs.copyFileSync(src, m.jar);
      } else {
        m.sha1 = m.sha1.toLowerCase();
        m.jar = path.join(P.cache, 'jars', m.sha1 + '.jar');
        if (!fs.existsSync(m.jar)) { await download(m.url, m.jar, m.sha1); fetched++; }
      }
    });
    alive();
    this.say(`Mods ready (${fetched} downloaded, ${included.length - fetched} from cache)`);

    // 3. scan
    for (const m of included) m.scan = scanJar(m.jar, m.sha1);
    this.say('Scanned all jars');

    const env = { minecraft: pack.minecraft, neoforge: pack.loaderVersion };
    const compat = checkCompat(included, env);
    const report = this._report({ latest, pack, cfg, repo, included, excluded, compat });
    if (report.from && report.from.sha !== sha) {
      try {
        const c = await fetchJson(`https://api.github.com/repos/${REPO}/compare/${report.from.sha}...${sha}`, { Accept: 'application/vnd.github+json' });
        report.commits = (c.commits || []).reverse().slice(0, 60).map((x) => ({
          sha: x.sha, message: x.commit.message.split('\n')[0], author: (x.author && x.author.login) || x.commit.author.name, date: x.commit.author.date,
        }));
      } catch { /* optional */ }
    }
    alive();
    this.job.report = report;
    this.job.plan = {
      sha, repo, pack: { minecraft: pack.minecraft, loaderVersion: pack.loaderVersion }, cfg,
      included: included.map(({ scan, ...m }) => m), excluded: excluded.map(({ scan, ...m }) => m),
    };
    this._save();

    // 4. boot test
    report.boot = await this._bootTest(dir, repo, pack, cfg, included);
    alive();
    this._verdict(report);
    this.job.phase = 'ready';
    this.say(`Report ready: ${report.verdict.toUpperCase()}`);
    this._save();
  }

  // ---- report ------------------------------------------------------------------------------------
  _report({ latest, pack, cfg, repo, included, excluded, compat }) {
    const cur = this.mc.current();
    const world = fs.existsSync(path.join(P.server, 'world'));
    const r = {
      from: cur ? { sha: cur.sha, date: cur.date, message: cur.message } : null,
      to: { sha: latest.sha, date: latest.date, message: latest.message },
      world, commits: [],
      loader: { from: cur && cur.loader, to: pack.loaderVersion },
      minecraft: { from: cur && cur.minecraft, to: pack.minecraft },
      mods: { added: [], removed: [], updated: [], unchanged: 0, total: included.length },
      excluded: excluded.map((m) => ({ title: m.title, key: m.key, reason: m.reason })),
      extras: included.filter((m) => m.extra).map((m) => ({ title: m.title, version: m.version, reason: m.reason })),
      clientHints: [],
      compat,
      worldgen: [],   // {level: critical|warning|notice|info, mod, text, details[]}
      content: [],    // removed content
      kubejs: [], include: [],
      boot: null, verdict: null,
    };
    const add = (level, mod, text, details = []) => r.worldgen.push({ level: world ? level : 'info', mod, text, details: details.slice(0, 40), more: Math.max(0, details.length - 40) });

    // mod ids other mods need on the server: a "looks client-only" library that is needed must stay
    const needed = new Map();
    for (const m of included) for (const d of m.scan.deps) {
      if (d.type === 'required' && d.side !== 'CLIENT' && !m.scan.mods.some((x) => x.modId === d.modId)) needed.set(d.modId, m.title);
    }
    for (const m of included) {
      if (!m.scan.clientOnlyHint) continue;
      const neededBy = m.scan.mods.map((x) => needed.get(x.modId)).find(Boolean);
      if (!neededBy) r.clientHints.push({ title: m.title, key: m.key, hint: m.scan.clientOnlyHint });
    }

    const oldByKey = new Map((cur ? cur.mods : []).map((m) => [m.key, m]));
    const newKeys = new Set(included.map((m) => m.key));
    const oldScan = (m) => readJson(path.join(P.cache, 'scan', m.sha1 + '.json'), null);
    const wgSummary = (s) => {
      const c = { ...s.worldgen.categories };
      return Object.keys(c).length ? sum(c) : '';
    };
    const heavy = (cats) => Object.keys(cats).some((c) => /^(noise_settings|density_function|noise|dimension|dimension_type|world_preset|multi_noise_biome_source_parameter_list|lithostitched:region)$/.test(c));
    const biomes = (cats) => Object.keys(cats).some((c) => c === 'biome' || c === 'lithostitched:region');

    for (const m of included) {
      const old = oldByKey.get(m.key);
      if (!old) {
        r.mods.added.push({ title: m.title, version: m.version, extra: !!m.extra });
        const s = m.scan, cats = s.worldgen.categories, files = Object.keys(s.worldgen.files);
        if (s.worldgen.vanilla.length) add('critical', m.title, `overrides ${s.worldgen.vanilla.length} vanilla world-gen files: new chunks will generate differently`, s.worldgen.vanilla);
        if (files.length) {
          const lvl = heavy(cats) ? 'critical' : 'warning';
          const what = biomes(cats) ? 'adds biomes/terrain' : 'adds world generation';
          add(lvl, m.title, `${what} (${wgSummary(s)}). Only new chunks get it; expect visible borders where new chunks meet explored ones.`);
        }
        if (Object.keys(s.worldgen.mixins).length) add('warning', m.title, `hooks into world-gen code: ${s.worldgen.mixinHints.slice(0, 12).join(', ')}`);
        if (s.worldgen.libs.length) add('notice', m.title, `uses world-gen library: ${s.worldgen.libs.join(', ')}`);
        continue;
      }
      if (old.sha1 === m.sha1) { r.mods.unchanged++; continue; }
      r.mods.updated.push({ title: m.title, from: old.version, to: m.version });
      const os = oldScan(old);
      const ns = m.scan;
      if (!os) { add('notice', m.title, 'previous version could not be compared (scan missing)'); continue; }
      const diff = (a, b) => {
        const out = [];
        for (const [k, v] of Object.entries(b)) if (!(k in a)) out.push('+ ' + k); else if (a[k] !== v) out.push('~ ' + k);
        for (const k of Object.keys(a)) if (!(k in b)) out.push('- ' + k);
        return out;
      };
      const d = diff(os.worldgen.files, ns.worldgen.files);
      if (d.length) {
        const heavyChange = d.some((x) => /\/(worldgen\/(noise_settings|density_function|noise|multi_noise|world_preset)|dimension(_type)?)\//.test(x))
          || d.some((x) => /data\/minecraft\/(?!tags\/)/.test(x)); // vanilla overrides; tags only add to vanilla
        add(heavyChange ? 'critical' : 'warning', m.title, `update changes ${d.length} world-gen files (+ added, ~ changed, - removed). New chunks may generate differently.`, d);
      }
      const dm = diff(os.worldgen.mixins, ns.worldgen.mixins);
      if (dm.length) add('notice', m.title, `world-gen code hooks changed (${ns.worldgen.mixinHints.slice(0, 8).join(', ') || 'removed'}). Performance mods normally keep output identical.`, dm.map((x) => x.replace(/\.class$/, '')));
      const oldIds = new Set(os.mods.map((x) => x.modId));
      const goneIds = [...oldIds].filter((id) => !ns.mods.some((x) => x.modId === id));
      if (goneIds.length) r.content.push({ level: 'warning', mod: m.title, text: `no longer provides mod id(s) ${goneIds.join(', ')}` });
    }

    for (const old of cur ? cur.mods : []) {
      if (newKeys.has(old.key)) continue;
      r.mods.removed.push({ title: old.title, version: old.version });
      const os = oldScan(old);
      if (!world) continue;
      const wgFiles = os ? Object.keys(os.worldgen.files).length : 0;
      if (wgFiles) r.worldgen.push({ level: 'critical', mod: old.title, text: `is removed but generated world content (${wgSummary(os)}). Its biomes, structures and blocks disappear from existing chunks.`, details: [] });
      if (!os || os.hasData || os.mods.length) {
        r.content.push({ level: 'warning', mod: old.title, text: 'is removed: any of its blocks, items or entities in the world will be deleted when those chunks load.' });
      }
    }

    // KubeJS + included pack files
    const curKjs = (cur && cur.kubejs) || {};
    for (const sub of cfg.kubejs || []) {
      const h = hashTree(path.join(repo, 'kubejs', sub));
      const o = curKjs[sub] || {};
      for (const f of new Set([...Object.keys(h), ...Object.keys(o)])) {
        if (h[f] === o[f]) continue;
        const state = !o[f] ? 'added' : !h[f] ? 'removed' : 'changed';
        let wg = /(^|\/)worldgen\//.test(f) || (sub === 'data' && /(biome|structure|feature)/i.test(f));
        if (!wg && h[f] && /\.js$/.test(f)) {
          const text = fs.readFileSync(path.join(repo, 'kubejs', sub, f), 'utf8');
          wg = /WorldgenEvents|worldgen|addOre|removeOres|biome_modifier|placed_feature|configured_feature/i.test(text);
        }
        r.kubejs.push({ file: `kubejs/${sub}/${f}`, state, worldgen: wg });
        if (wg) add('warning', 'KubeJS', `kubejs/${sub}/${f} (${state}) touches world generation`);
      }
    }
    const curInc = (cur && cur.include) || {};
    for (const inc of cfg.include || []) {
      const h = hashTree(path.join(repo, inc));
      const o = curInc[inc] || {};
      const changed = JSON.stringify(h) !== JSON.stringify(o);
      if (!changed) continue;
      r.include.push({ path: inc, files: Object.keys(h).length });
      if (/tectonic|terrablender|lithostitched|worldgen/i.test(inc) && cur) {
        add('critical', 'Pack config', `${inc} changed: it shapes the terrain, so new chunks will not line up with explored ones.`);
      }
    }

    if (cur && r.minecraft.from && r.minecraft.from !== r.minecraft.to) {
      r.compat.errors.unshift({ mod: 'Pack', text: `Minecraft version changes ${r.minecraft.from} -> ${r.minecraft.to}. Worlds cannot be safely moved this way automatically.` });
    }
    return r;
  }

  _verdict(r) {
    const bootOk = r.boot && r.boot.ok;
    if (bootOk && r.compat.errors.length) {
      // the real loader accepted it, so treat static errors as warnings (keep MC version change as blocker)
      const keep = r.compat.errors.filter((e) => e.mod === 'Pack');
      r.compat.warnings.unshift(...r.compat.errors.filter((e) => e.mod !== 'Pack').map((e) => ({ ...e, text: e.text + ' (but the boot test passed)' })));
      r.compat.errors = keep;
    }
    const levels = [...r.worldgen, ...r.content].map((x) => x.level);
    if (!bootOk || r.compat.errors.length) r.verdict = 'blocked';
    else if (levels.includes('critical') || levels.includes('warning')) r.verdict = 'review';
    else r.verdict = 'safe';
  }

  // ---- boot test ---------------------------------------------------------------------------------
  async _bootTest(stagingDir, repo, pack, cfg, included) {
    const dir = path.join(stagingDir, 'boot');
    rmrf(dir); fs.mkdirSync(path.join(dir, 'mods'), { recursive: true });
    await mcmod.ensureNeoForge(pack.loaderVersion, (t) => this.say(t));
    mcmod.linkLibraries(dir, pack.loaderVersion);
    for (const m of included) linkOrCopy(m.jar, path.join(dir, 'mods', m.file));
    for (const sub of cfg.kubejs || []) copyTree(path.join(repo, 'kubejs', sub), path.join(dir, 'kubejs', sub));
    for (const inc of cfg.include || []) copyTree(path.join(repo, inc), path.join(dir, inc));
    fs.writeFileSync(path.join(dir, 'eula.txt'), 'eula=true\n');
    mcmod.writeJvmArgs(dir, parseMem(cfg.bootTestMemory || '6G'));
    mcmod.writeProperties(dir, {}, {
      'server-port': 25590, 'online-mode': false, 'enable-rcon': false, 'enable-query': false, 'level-name': 'world',
      'level-seed': 'create-infinity-boot-test', motd: 'boot test', 'max-players': 1, 'view-distance': 4,
      'simulation-distance': 4, 'spawn-protection': 0, 'max-tick-time': -1,
    });

    this.say('Boot test: starting a throwaway server with the new mods (this takes a few minutes)');
    const started = Date.now();
    const logFile = path.join(stagingDir, 'boot.log');
    const out = fs.createWriteStream(logFile);
    const lines = [];
    let done = false, stopping = false;
    const result = await new Promise((resolve) => {
      const child = spawn('java', ['@user_jvm_args.txt', '@' + mcmod.neoforgeArgsFile(pack.loaderVersion), 'nogui'], {
        cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], detached: true,
      });
      this._child = child;
      let buf = '';
      const onData = (d) => {
        out.write(d);
        buf += d.toString();
        const parts = buf.split('\n'); buf = parts.pop();
        for (const raw of parts) {
          const l = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
          lines.push(l); if (lines.length > 20000) lines.shift();
          if (/Loading \d+ mods|Preparing level|Preparing start region|Loaded \d+ recipes/i.test(l)) this.say('Boot test: ' + l.replace(/^\[[^\]]*\]\s*(\[[^\]]*\]\s*)*:?\s*/, '').slice(0, 160));
          if (!done && /Done \(\d+[.,]\d+s\)!/.test(l)) {
            done = true; stopping = true;
            this.say(`Boot test: server started fine in ${Math.round((Date.now() - started) / 1000)}s, stopping it`);
            try { child.stdin.write('stop\n'); } catch { /* closed */ }
            setTimeout(() => mcmod.killGroup(child.pid, 'SIGKILL'), 180e3).unref();
          }
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      const timer = setTimeout(() => {
        if (!done) { this.say('Boot test: timed out'); mcmod.killGroup(child.pid, 'SIGKILL'); }
      }, BOOT_TIMEOUT);
      child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, err: e.message }); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code }); });
    });
    this._child = null;
    out.end();
    const seconds = Math.round((Date.now() - started) / 1000);

    const errors = [];
    for (let i = 0; i < lines.length && errors.length < 60; i++) {
      if (/\/(ERROR|FATAL)\]|\[(ERROR|FATAL)\]/.test(lines[i])) errors.push(lines[i].slice(0, 400));
    }
    let crash = null;
    try {
      const cd = path.join(dir, 'crash-reports');
      const f = fs.readdirSync(cd).filter((x) => x.endsWith('.txt'))[0];
      if (f) crash = fs.readFileSync(path.join(cd, f), 'utf8').slice(0, 15000);
    } catch { /* no crash report */ }
    const loadingError = lines.filter((l) => /Mod loading|ModLoadingException|missing|requires|Failed to|Mixin apply failed|Caused by/i.test(l)).slice(0, 40);
    rmrf(dir);
    const ok = done && !crash;
    if (!ok) this.say(`Boot test FAILED after ${seconds}s${result.err ? ': ' + result.err : ''}`);
    return {
      ok, seconds, errorLines: errors, errorCount: lines.filter((l) => /\/(ERROR|FATAL)\]|\[(ERROR|FATAL)\]/.test(l)).length,
      crash, hints: ok ? [] : loadingError, tail: ok ? [] : lines.slice(-80),
    };
  }

  // ---- approve / cancel / rollback ---------------------------------------------------------------
  async approve(force) {
    const j = this.job;
    if (!j || j.phase !== 'ready') throw new Error('there is no update report waiting for approval');
    if (j.report.verdict === 'blocked' && !force) throw new Error('this update is blocked; it can only be forced');
    j.phase = 'applying'; j.approvedAt = new Date().toISOString(); j.forced = !!force; this._save();
    this._apply().catch((e) => {
      this.say('FAILED: ' + e.message);
      j.phase = 'failed'; j.error = e.message; this.mc.busy = null; this._save();
    });
  }

  async _apply() {
    const mc = this.mc;
    const j = this.job; const plan = j.plan;
    mc.busy = 'update';
    const world = fs.existsSync(path.join(P.server, 'world'));
    if (world) { this.say('Backing up the world'); await backup.create(mc, 'pre-update', short(plan.sha)); }
    if (mc.pid) { this.say('Stopping the server'); await mc.stop(); }
    await mcmod.ensureNeoForge(plan.pack.loaderVersion, (t) => this.say(t));

    const cur = mc.current();
    if (cur) {
      const rel = path.join(P.releases, `${Date.now()}_${short(cur.sha)}`);
      fs.mkdirSync(rel, { recursive: true });
      this._moveSet(P.server, rel, cur.serverConfig || DEFAULT_CFG);
      writeJson(path.join(rel, 'current.json'), cur);
      this.say(`Previous version kept for rollback (${short(cur.sha)})`);
    } else {
      rmrf(path.join(P.server, 'mods'));
    }

    this.say('Installing mods and scripts');
    fs.mkdirSync(path.join(P.server, 'mods'), { recursive: true });
    for (const m of plan.included) linkOrCopy(m.jar, path.join(P.server, 'mods', m.file));
    const kubejs = {}, include = {};
    for (const sub of plan.cfg.kubejs || []) {
      rmrf(path.join(P.server, 'kubejs', sub));
      copyTree(path.join(plan.repo, 'kubejs', sub), path.join(P.server, 'kubejs', sub));
      kubejs[sub] = hashTree(path.join(plan.repo, 'kubejs', sub));
    }
    for (const inc of plan.cfg.include || []) {
      rmrf(path.join(P.server, inc));
      copyTree(path.join(plan.repo, inc), path.join(P.server, inc));
      include[inc] = hashTree(path.join(plan.repo, inc));
    }
    const next = {
      sha: plan.sha, date: j.target.date, message: j.target.message, appliedAt: new Date().toISOString(),
      loader: plan.pack.loaderVersion, minecraft: plan.pack.minecraft,
      mods: plan.included.map(({ jar, ...m }) => m), excluded: plan.excluded, kubejs, include, serverConfig: plan.cfg,
    };
    writeJson(statePath('current.json'), next);
    const hist = readJson(statePath('history.json'), []);
    hist.unshift({ sha: plan.sha, message: j.target.message, appliedAt: next.appliedAt, verdict: j.report.verdict, forced: j.forced, from: cur && cur.sha });
    writeJson(statePath('history.json'), hist.slice(0, 50));
    writeJson(path.join(P.state, 'reports', `${short(plan.sha)}.json`), j.report);

    this._pruneReleases();
    this._discardStaging(j);
    this._cleanCache();
    mc.busy = null;
    this.say('Starting the server');
    await mc.start();
    j.phase = 'done'; this._save();
    this.say(`Update to ${short(plan.sha)} applied`);
  }

  // move mods + kubejs + included files from one root to another
  _moveSet(fromRoot, toRoot, cfg) {
    const mv = (rel) => {
      const a = path.join(fromRoot, rel), b = path.join(toRoot, rel);
      if (!fs.existsSync(a)) return;
      fs.mkdirSync(path.dirname(b), { recursive: true });
      fs.renameSync(a, b);
    };
    mv('mods');
    for (const sub of cfg.kubejs || []) mv(path.join('kubejs', sub));
    for (const inc of cfg.include || []) mv(inc);
  }

  _releases() {
    try { return fs.readdirSync(P.releases).filter((d) => fs.existsSync(path.join(P.releases, d, 'current.json'))).sort().reverse(); } catch { return []; }
  }
  _pruneReleases() { this._releases().slice(KEEP_RELEASES).forEach((d) => rmrf(path.join(P.releases, d))); }

  async rollback() {
    if (this.job && ['checking', 'applying', 'rolling-back'].includes(this.job.phase)) throw new Error('an update is in progress');
    const rel = this._releases()[0];
    if (!rel) throw new Error('there is no previous version to roll back to');
    const mc = this.mc;
    const prev = readJson(path.join(P.releases, rel, 'current.json'), null);
    const cur = mc.current();
    this.job = { id: Date.now().toString(36), phase: 'rolling-back', startedAt: new Date().toISOString(), log: [], report: null, target: { sha: prev.sha, message: prev.message, date: prev.date } };
    this._save();
    (async () => {
      mc.busy = 'rollback';
      if (fs.existsSync(path.join(P.server, 'world'))) { this.say('Backing up the world'); await backup.create(mc, 'pre-update', 'rollback'); }
      if (mc.pid) { this.say('Stopping the server'); await mc.stop(); }
      await mcmod.ensureNeoForge(prev.loader, (t) => this.say(t));
      const trash = path.join(P.staging, 'rolled-back-' + Date.now());
      this._moveSet(P.server, trash, (cur && cur.serverConfig) || DEFAULT_CFG);
      rmrf(trash);
      this._moveSet(path.join(P.releases, rel), P.server, prev.serverConfig || DEFAULT_CFG);
      writeJson(statePath('current.json'), { ...prev, appliedAt: new Date().toISOString() });
      rmrf(path.join(P.releases, rel));
      const hist = readJson(statePath('history.json'), []);
      hist.unshift({ sha: prev.sha, message: 'Rolled back to ' + short(prev.sha), appliedAt: new Date().toISOString(), verdict: 'rollback', from: cur && cur.sha });
      writeJson(statePath('history.json'), hist.slice(0, 50));
      mc.busy = null;
      this.say('Starting the server');
      await mc.start();
      this.job.phase = 'done'; this._save();
      this.say(`Rolled back to ${short(prev.sha)}`);
    })().catch((e) => { this.say('FAILED: ' + e.message); this.job.phase = 'failed'; this.job.error = e.message; mc.busy = null; this._save(); });
  }

  cancel() {
    const j = this.job;
    if (!j) return;
    if (j.phase === 'checking' && this._child) mcmod.killGroup(this._child.pid, 'SIGKILL');
    if (!['checking', 'ready', 'failed'].includes(j.phase)) throw new Error('cannot cancel now');
    this._discardStaging(j);
    j.phase = 'cancelled'; this._save();
  }

  _discardStaging(j) { if (j && j.staging) rmrf(j.staging); }

  // Delete cached jars nothing refers to anymore.
  _cleanCache() {
    const keep = new Set();
    const add = (c) => (c && c.mods || []).forEach((m) => keep.add(m.sha1));
    add(this.mc.current());
    for (const d of this._releases()) add(readJson(path.join(P.releases, d, 'current.json'), null));
    for (const f of fs.readdirSync(path.join(P.cache, 'jars'))) {
      if (!keep.has(f.replace(/\.jar$/, ''))) rmrf(path.join(P.cache, 'jars', f));
    }
  }

  history() { return readJson(statePath('history.json'), []); }
}

module.exports = { Updater };
