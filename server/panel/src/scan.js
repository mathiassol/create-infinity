'use strict';
// Static analysis of mod jars: what a jar provides/needs, and everything it does to world generation.
const fs = require('fs');
const path = require('path');
const { Zip } = require('./zip');
const toml = require('./toml');
const { P, readJson, writeJson } = require('./util');

const SCAN_VERSION = 4; // bump to invalidate cached scans

// Data files that shape world generation.
const WG_RULES = [
  [/^data\/[^/]+\/worldgen\/([^/]+)\//, (m) => m[1]],
  [/^data\/[^/]+\/dimension\//, () => 'dimension'],
  [/^data\/[^/]+\/dimension_type\//, () => 'dimension_type'],
  [/^data\/[^/]+\/(?:neoforge|forge)\/(biome_modifier|structure_modifier)\//, (m) => m[1]],
  [/^data\/[^/]+\/tags\/worldgen\/([^/]+)\//, (m) => 'tag:' + m[1]],
  [/^data\/[^/]+\/structures?\/.+\.nbt$/, () => 'structure_template'],
  [/^data\/[^/]+\/lithostitched\/([^/]+)\//, (m) => 'lithostitched:' + m[1]],
  [/^data\/[^/]+\/tags\/blocks?\/[^/]*(replaceable|carver|base_stone)[^/]*\.json$/, () => 'tag:worldgen_blocks'],
];
// Mixin TARGET classes that take part in generating chunks. A mixin into one of these can change
// what new chunks look like (perf mods like Lithium/ModernFix also land here; they aim for identical output).
function isWorldgenTarget(cls) {
  const c = cls.replace(/\./g, '/');
  if (!c.startsWith('net/minecraft/world/level/')) return false;
  const r = c.slice('net/minecraft/world/level/'.length);
  if (r.startsWith('levelgen/structure/templatesystem/')) return false; // schematics/templates, used by Create etc.
  if (/^levelgen\/(Heightmap|structure\/BoundingBox|LegacyRandomSource|RandomSupport|XoroshiroRandomSource|SingleThreadedRandomSource|ThreadSafeLegacyRandomSource|PositionalRandomFactory|WorldgenRandom)\b/.test(r)) return false;
  return r.startsWith('levelgen/')
    || /^biome\/(BiomeSource|MultiNoiseBiomeSource|TheEndBiomeSource|FixedBiomeSource|CheckerboardColumnBiomeSource|Climate|BiomeGenerationSettings|MobSpawnSettings|FeatureSorter|OverworldBiomeBuilder)/.test(r)
    || /^chunk\/(ChunkGenerator|status\/)/.test(r)
    || /^dimension\/LevelStem/.test(r);
}

// Read the @Mixin(value=..., targets=...) annotation of a class file.
function mixinTargets(buf) {
  try {
    if (buf.readUInt32BE(0) !== 0xcafebabe) return [];
    let p = 8;
    const count = buf.readUInt16BE(p); p += 2;
    const utf8 = new Array(count);
    for (let i = 1; i < count; i++) {
      const tag = buf[p++];
      switch (tag) {
        case 1: { const len = buf.readUInt16BE(p); utf8[i] = buf.toString('utf8', p + 2, p + 2 + len); p += 2 + len; break; }
        case 3: case 4: case 9: case 10: case 11: case 12: case 17: case 18: p += 4; break;
        case 5: case 6: p += 8; i++; break;
        case 7: case 8: case 16: case 19: case 20: p += 2; break;
        case 15: p += 3; break;
        default: return [];
      }
    }
    p += 6; // access, this, super
    const ifaces = buf.readUInt16BE(p); p += 2 + ifaces * 2;
    const skipMembers = () => {
      const n = buf.readUInt16BE(p); p += 2;
      for (let k = 0; k < n; k++) {
        p += 6;
        const ac = buf.readUInt16BE(p); p += 2;
        for (let a = 0; a < ac; a++) { p += 2; const len = buf.readUInt32BE(p); p += 4 + len; }
      }
    };
    skipMembers(); skipMembers();
    const out = [];
    const readValue = () => {
      const t = String.fromCharCode(buf[p++]);
      if ('BCDFIJSZs'.includes(t)) { const v = utf8[buf.readUInt16BE(p)]; p += 2; return { t, v }; }
      if (t === 'c') { const v = utf8[buf.readUInt16BE(p)]; p += 2; return { t, v }; }
      if (t === 'e') { p += 4; return { t }; }
      if (t === '@') { readAnn(); return { t }; }
      if (t === '[') { const n = buf.readUInt16BE(p); p += 2; const arr = []; for (let k = 0; k < n; k++) arr.push(readValue()); return { t, arr }; }
      throw new Error('bad annotation');
    };
    const readAnn = (collect) => {
      const type = utf8[buf.readUInt16BE(p)]; p += 2;
      const n = buf.readUInt16BE(p); p += 2;
      for (let k = 0; k < n; k++) {
        const name = utf8[buf.readUInt16BE(p)]; p += 2;
        const v = readValue();
        if (collect && type === 'Lorg/spongepowered/asm/mixin/Mixin;' && (name === 'value' || name === 'targets')) {
          for (const x of v.arr || [v]) {
            if (x.t === 'c' && x.v) out.push(x.v.replace(/^L|;$/g, ''));
            if (x.t === 's' && x.v) out.push(x.v.replace(/\./g, '/'));
          }
        }
      }
    };
    const ac = buf.readUInt16BE(p); p += 2;
    for (let a = 0; a < ac; a++) {
      const name = utf8[buf.readUInt16BE(p)]; p += 2;
      const len = buf.readUInt32BE(p); p += 4;
      const end = p + len;
      if (name === 'RuntimeInvisibleAnnotations' || name === 'RuntimeVisibleAnnotations') {
        const n = buf.readUInt16BE(p); p += 2;
        for (let k = 0; k < n; k++) readAnn(true);
      }
      p = end;
    }
    return out;
  } catch { return []; }
}
// Libraries whose only job is to change world generation.
const WG_LIBS = ['terrablender', 'lithostitched', 'biolith', 'tectonic', 'blueprint'];

function wgCategory(name) {
  for (const [re, f] of WG_RULES) { const m = re.exec(name); if (m) return f(m); }
  return null;
}

function manifestAttrs(zip) {
  const mf = zip.readText('META-INF/MANIFEST.MF');
  const out = {};
  if (!mf) return out;
  const lines = mf.replace(/\r/g, '').split('\n');
  let last = null;
  for (const l of lines) {
    if (l.startsWith(' ') && last) { out[last] += l.slice(1); continue; }
    const k = l.indexOf(':');
    if (k > 0) { last = l.slice(0, k).trim(); out[last] = l.slice(k + 1).trim(); }
  }
  return out;
}

// Mods + deps declared by a jar's (neoforge.)mods.toml. Also recurses into jar-in-jar.
function readModsToml(zip, depth = 0) {
  const res = { mods: [], deps: [], mixinConfigs: [], nested: [], error: null };
  const text = zip.readText('META-INF/neoforge.mods.toml') || zip.readText('META-INF/mods.toml');
  const attrs = manifestAttrs(zip);
  if (attrs.MixinConfigs) res.mixinConfigs.push(...attrs.MixinConfigs.split(',').map((s) => s.trim()).filter(Boolean));
  if (text) {
    let t;
    try { t = toml.parse(text); } catch (e) { res.error = 'mods.toml unreadable: ' + e.message; }
    if (t) {
      const jarVersion = attrs['Implementation-Version'] || null;
      const fix = (v) => (typeof v === 'string' && v.includes('${') ? (v.includes('jarVersion') ? jarVersion : null) : v);
      for (const m of t.mods || []) {
        if (m.modId) res.mods.push({ modId: String(m.modId), version: fix(m.version) || null, name: m.displayName || m.modId });
      }
      const single = res.mods.length === 1 ? res.mods[0].modId : null;
      for (const [owner, list] of Object.entries(t.dependencies || {})) {
        const ownerId = owner.includes('${') ? single : owner;
        for (const d of Array.isArray(list) ? list : []) {
          if (!d || !d.modId) continue;
          let type = d.type ? String(d.type).toLowerCase() : (d.mandatory === false ? 'optional' : 'required');
          res.deps.push({
            owner: ownerId, modId: String(d.modId), type,
            range: d.versionRange ? String(d.versionRange) : '*',
            side: String(d.side || 'BOTH').toUpperCase(),
          });
        }
      }
      for (const mx of t.mixins || []) if (mx && mx.config) res.mixinConfigs.push(String(mx.config));
    }
  }
  if (depth < 3) {
    for (const name of zip.names()) {
      if (!/^META-INF\/jarjar\/[^/]+\.jar$/.test(name)) continue;
      try {
        const inner = readModsToml(new Zip(zip.read(name)), depth + 1);
        for (const m of inner.mods) res.nested.push({ ...m, file: path.basename(name) });
        res.nested.push(...inner.nested);
        res.deps.push(...inner.deps.map((d) => ({ ...d, nested: true })));
      } catch { /* plain library jar */ }
    }
  }
  res.mixinConfigs = [...new Set(res.mixinConfigs)];
  return res;
}

function scanMixins(zip, configs) {
  const out = { common: 0, client: 0, server: 0, wg: {}, wgHints: [] };
  const hints = new Set();
  for (const cfgName of configs) {
    let cfg;
    try { cfg = JSON.parse(zip.readText(cfgName) || 'null'); } catch { cfg = null; }
    if (!cfg) continue;
    const pkg = (cfg.package || '').replace(/\./g, '/');
    for (const side of ['mixins', 'server', 'client']) {
      const list = Array.isArray(cfg[side]) ? cfg[side] : [];
      out[side === 'mixins' ? 'common' : side] += list.length;
      if (side === 'client') continue;
      for (const cls of list) {
        const file = `${pkg}/${String(cls).replace(/\./g, '/')}.class`;
        const e = zip.entries.get(file);
        if (!e) continue;
        let targets;
        try { targets = mixinTargets(zip.read(file)); } catch { continue; }
        const hit = targets.filter(isWorldgenTarget);
        if (hit.length) {
          out.wg[file] = e.crc;
          for (const h of hit) hints.add(h.split('/').pop().replace(/\$.*/, ''));
        }
      }
    }
  }
  out.wgHints = [...hints];
  return out;
}

function scanJar(file, sha1) {
  const cacheFile = path.join(P.cache, 'scan', sha1 + '.json');
  const cached = readJson(cacheFile, null);
  if (cached && cached.v === SCAN_VERSION) return cached;

  const res = {
    v: SCAN_VERSION, sha1, mods: [], nested: [], deps: [], error: null,
    mixins: { common: 0, client: 0, server: 0 },
    worldgen: { files: {}, categories: {}, vanilla: [], mixins: {}, mixinHints: [], libs: [] },
    hasData: false, clientOnlyHint: null,
  };
  let zip;
  try { zip = new Zip(fs.readFileSync(file)); } catch (e) { res.error = 'not a readable jar: ' + e.message; writeJson(cacheFile, res); return res; }

  const mt = readModsToml(zip);
  Object.assign(res, { mods: mt.mods, nested: mt.nested, deps: mt.deps });
  if (mt.error) res.error = mt.error;

  for (const e of zip.entries.values()) {
    if (e.name.startsWith('data/')) res.hasData = true;
    const cat = wgCategory(e.name);
    if (!cat) continue;
    res.worldgen.files[e.name] = e.crc;
    res.worldgen.categories[cat] = (res.worldgen.categories[cat] || 0) + 1;
    if (e.name.startsWith('data/minecraft/') && !e.name.includes('/tags/')) res.worldgen.vanilla.push(e.name);
  }

  const mx = scanMixins(zip, mt.mixinConfigs);
  res.mixins = { common: mx.common, client: mx.client, server: mx.server };
  res.worldgen.mixins = mx.wg;
  res.worldgen.mixinHints = mx.wgHints;
  res.worldgen.libs = [...new Set(mt.deps.filter((d) => !d.nested && WG_LIBS.includes(d.modId) && d.type === 'required').map((d) => d.modId))];

  const ownIds = res.mods.map((m) => m.modId);
  if (!res.mods.length && !res.nested.length) res.clientOnlyHint = null; // plain library
  else if (mx.client > 0 && mx.common === 0 && mx.server === 0 && !res.hasData) {
    res.clientOnlyHint = 'only has client-side mixins and no game data';
  } else if (res.deps.some((d) => !d.nested && ownIds.includes(d.owner) && d.modId === 'minecraft' && d.side === 'CLIENT')) {
    res.clientOnlyHint = 'declares its Minecraft dependency as client-side only';
  }
  writeJson(cacheFile, res);
  return res;
}

// ---- Maven-style version ranges -------------------------------------------------------------
const QUAL = { alpha: 1, a: 1, beta: 2, b: 2, milestone: 3, m: 3, rc: 4, cr: 4, snapshot: 5, '': 6, final: 6, ga: 6, release: 6, sp: 7 };
function tokens(v) {
  return String(v).toLowerCase().split(/[.\-+_]/).filter((t) => t !== '').flatMap((t) => t.match(/\d+|[a-z]+/g) || []);
}
function cmpVersion(a, b) {
  const x = tokens(a), y = tokens(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i], q = y[i];
    if (p === undefined || q === undefined) {
      const rest = p === undefined ? q : p;
      const sign = p === undefined ? -1 : 1;
      if (/^\d+$/.test(rest)) return Number(rest) === 0 && i === Math.max(x.length, y.length) - 1 ? 0 : sign;
      return QUAL[rest] !== undefined && QUAL[rest] < 6 ? -sign : sign;
    }
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) { const d = Number(p) - Number(q); if (d) return Math.sign(d); continue; }
    if (pn !== qn) return pn ? 1 : -1;
    const pq = QUAL[p] ?? 6.5, qq = QUAL[q] ?? 6.5;
    if (pq !== qq) return Math.sign(pq - qq);
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}
function inRange(version, range) {
  if (!range || range === '*' || !version) return true;
  const r = range.trim();
  if (!/^[[(]/.test(r)) return true; // a bare version is a "soft" requirement: anything goes
  const parts = r.match(/[[(][^\])]*[\])]/g) || [];
  return parts.some((p) => {
    const lo = p[0], hi = p[p.length - 1];
    const inner = p.slice(1, -1);
    if (!inner.includes(',')) return cmpVersion(version, inner) === 0;
    const [a, b] = inner.split(',').map((s) => s.trim());
    if (a && (lo === '[' ? cmpVersion(version, a) < 0 : cmpVersion(version, a) <= 0)) return false;
    if (b && (hi === ']' ? cmpVersion(version, b) > 0 : cmpVersion(version, b) >= 0)) return false;
    return true;
  });
}

// Check a whole mod set for missing/incompatible/duplicate mods.
// mods: [{key, title, scan}], env: {minecraft, neoforge}
function checkCompat(mods, env) {
  const errors = [], warnings = [];
  const provided = new Map([['minecraft', env.minecraft], ['neoforge', env.neoforge], ['forge', env.neoforge], ['javafml', '*']]);
  const owners = new Map();
  for (const m of mods) {
    if (m.scan.error) warnings.push({ mod: m.title, text: m.scan.error });
    for (const x of m.scan.mods) {
      if (owners.has(x.modId) && owners.get(x.modId) !== m.title) {
        errors.push({ mod: m.title, text: `mod id "${x.modId}" is also provided by ${owners.get(x.modId)} (duplicate mod)` });
      }
      owners.set(x.modId, m.title);
      provided.set(x.modId, x.version || '*');
    }
  }
  for (const m of mods) for (const x of m.scan.nested) if (!provided.has(x.modId)) provided.set(x.modId, x.version || '*');

  const seen = new Set();
  for (const m of mods) {
    for (const d of m.scan.deps) {
      if (d.side === 'CLIENT') continue;
      const key = `${m.title}|${d.modId}|${d.type}|${d.range}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const have = provided.get(d.modId);
      const where = d.nested ? ' (from a bundled library)' : '';
      if (d.type === 'required') {
        if (have === undefined) errors.push({ mod: m.title, text: `needs "${d.modId}" ${d.range}, which is not installed${where}` });
        else if (have !== '*' && !inRange(have, d.range)) {
          // NeoForge itself is lenient about these, so this is a warning; the boot test has the final say.
          warnings.push({ mod: m.title, text: `asks for ${d.modId} ${d.range}, server has ${have}${where}` });
        }
      } else if (d.type === 'incompatible' && have !== undefined && inRange(have === '*' ? null : have, d.range)) {
        errors.push({ mod: m.title, text: `is incompatible with "${d.modId}" ${d.range}, which is installed` });
      } else if (d.type === 'discouraged' && have !== undefined && inRange(have === '*' ? null : have, d.range)) {
        warnings.push({ mod: m.title, text: `discourages use with "${d.modId}" ${d.range}` });
      } else if (d.type === 'optional' && have !== undefined && have !== '*' && !inRange(have, d.range)) {
        warnings.push({ mod: m.title, text: `optional ${d.modId} ${d.range} expected, server has ${have}` });
      }
    }
  }
  return { errors, warnings };
}

module.exports = { scanJar, checkCompat, inRange, cmpVersion, wgCategory };
