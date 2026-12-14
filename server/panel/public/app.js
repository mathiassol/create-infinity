'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (sha) => (sha ? sha.slice(0, 7) : '–');
const gb = (b) => (b == null ? '–' : (b / 1073741824).toFixed(b >= 1073741824 * 10 ? 0 : 1) + ' GB');
const mb = (b) => (b / 1048576 >= 1024 ? gb(b) : Math.round(b / 1048576) + ' MB');
const ago = (iso) => {
  if (!iso) return '–';
  const s = Math.round((Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return Math.round(s / 86400) + ' d ago';
};
const dur = (iso) => {
  if (!iso) return '';
  let s = Math.round((Date.now() - new Date(iso)) / 1000);
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60);
  return (d ? d + 'd ' : '') + (h || d ? h + 'h ' : '') + m + 'm';
};
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '–');

async function api(method, url, body) {
  const r = await fetch(url, {
    method, headers: { 'Content-Type': 'application/json', 'X-Panel': '1' },
    body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin',
  });
  if (r.status === 401 && url !== '/api/login') { showLogin(); throw new Error('login required'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
  return data;
}
function toast(text, bad) {
  const t = $('#toast'); t.textContent = text; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 3000);
}
async function act(fn, ok) {
  try { const r = await fn(); if (ok) toast(ok); refresh(); return r; } catch (e) { if (e.message !== 'login required') toast(e.message, true); }
}
function modal(title, html, okText = 'OK', danger = false) {
  return new Promise((resolve) => {
    const d = $('#modal');
    $('#modal-title').textContent = title; $('#modal-body').innerHTML = html;
    const ok = $('#modal-ok'); ok.textContent = okText; ok.className = danger ? 'danger' : 'primary'; ok.hidden = !okText;
    d.onclose = () => resolve(d.returnValue === 'ok');
    d.returnValue = ''; d.showModal();
  });
}

// ---- login --------------------------------------------------------------------------------------
function showLogin() { $('#app').hidden = true; $('#login').hidden = false; $('#password').focus(); }
$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  try { await api('POST', '/api/login', { password: $('#password').value }); $('#login').hidden = true; start(); }
  catch (err) { $('#login-error').textContent = err.message; }
};
$('#logout').onclick = async () => { await fetch('/api/logout'); showLogin(); };

// ---- tabs -----------------------------------------------------------------------------------------
let tab = location.hash.slice(1) || 'overview';
function setTab(t) {
  tab = t; location.hash = t;
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
  $$('.tab').forEach((s) => { s.hidden = s.id !== 'tab-' + t; });
  if (t === 'console') { pollConsole(); setTimeout(() => $('#console-cmd').focus(), 50); }
  refresh();
}
$('#tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); };
document.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); if (g) setTab(g.dataset.goto); });

// ---- status / overview ----------------------------------------------------------------------------
let S = null;
async function refresh() {
  try { S = await api('GET', '/api/status'); } catch { return; }
  renderOverview();
  if (tab === 'players') renderPlayers();
  if (tab === 'backups') renderBackups();
  if (tab === 'updates') renderUpdates();
}
function renderOverview() {
  const s = S.server, u = S.update;
  const st = s.busy ? 'busy' : s.state;
  const pill = $('#state-pill');
  pill.textContent = s.busy ? s.busy + '…' : s.state; pill.className = 'pill ' + st;
  $('#address').textContent = s.address || '';
  $('#s-state').textContent = s.state[0].toUpperCase() + s.state.slice(1);
  $('#s-uptime').textContent = s.state === 'running' ? 'up ' + dur(s.startedAt) : s.busy ? s.busy + ' in progress' : '';
  $('#s-players').textContent = s.state === 'running' ? `${s.players.length} / ${s.maxPlayers || S.properties.maxPlayers || '–'}` : '–';
  $('#s-player-names').textContent = s.players.join(', ');
  $('#s-tps').textContent = s.tps != null ? s.tps.toFixed(1) + ' TPS' : '–';
  $('#s-mspt').textContent = s.mspt != null ? s.mspt.toFixed(1) + ' ms per tick' : '';
  const xmx = S.memXmx ? parseInt(S.memXmx, 10) * 1073741824 : null;
  $('#s-mem').textContent = s.rss ? gb(s.rss) + (xmx ? ' / ' + gb(xmx) : '') : '–';
  const memCap = xmx || S.memLimit;
  $('#s-mem-bar').style.width = s.rss && memCap ? Math.min(100, (s.rss / memCap) * 100) + '%' : '0';
  $('#s-cpu').textContent = s.pid ? s.cpu.toFixed(1) : '–';
  if (S.disk) {
    $('#s-disk').textContent = gb(S.disk.total - S.disk.free);
    $('#s-disk-sub').textContent = `world ${mb(S.worldSize)} · backups ${mb(S.backupsSize)} · ${gb(S.disk.free)} free`;
  }
  const running = s.state === 'running' || s.state === 'starting';
  $('#btn-start').disabled = running || !!s.busy || s.state === 'stopping' || !u.applied;
  $('#btn-stop').disabled = !running || !!s.busy;
  $('#btn-restart').disabled = !running || !!s.busy;
  $('#btn-kill').disabled = !s.pid;

  const p = S.properties;
  $('#props').innerHTML = `<dt>Address</dt><dd class="mono">${esc(s.address || '–')}</dd><dt>Difficulty</dt><dd>${esc(p.difficulty || '–')}</dd>`
    + `<dt>Max players</dt><dd>${esc(p.maxPlayers || '–')}</dd><dt>Whitelist</dt><dd>${p.whitelist === 'true' ? 'on' : esc(p.whitelist || '–')}</dd>`
    + `<dt>View distance</dt><dd>${esc(p.viewDistance || '–')}</dd>`;
  $('#version').innerHTML = u.applied
    ? `<dt>Installed</dt><dd><span class="mono">${short(u.applied.sha)}</span> · ${esc(u.applied.message)}</dd><dt>Pack date</dt><dd>${when(u.applied.date)}</dd>`
      + `<dt>Installed</dt><dd>${ago(u.applied.appliedAt)} · ${u.applied.mods} server mods</dd>`
      + `<dt>Latest</dt><dd>${u.latest ? `<span class="mono">${short(u.latest.sha)}</span> · ${esc(u.latest.message)}` : '–'}</dd>`
    : '<dt>Installed</dt><dd>Nothing yet. Open Updates and install the pack.</dd>';

  $('#update-banner').hidden = !u.updateAvailable || !u.applied;
  $('#update-banner-text').textContent = u.latest ? `"${u.latest.message}" (${ago(u.latest.date)})` : '';
  $('#update-dot').hidden = !(u.updateAvailable || (u.job && u.job.phase === 'ready'));
  $('#crash-banner').hidden = s.state !== 'crashed';
  $('#crash-text').textContent = s.lastCrash ? ago(s.lastCrash.at) : '';
  const set = S.settings || {};
  if (document.activeElement.closest && !document.activeElement.closest('#tab-overview .card:last-child')) {
    $('#set-autorestart').checked = set.autoRestart !== false;
    $('#set-daily').checked = set.dailyBackup !== false;
    $('#set-memory').value = set.memory || '';
  }
}
$('#address').onclick = () => { navigator.clipboard.writeText($('#address').textContent); toast('Address copied'); };
$('#btn-start').onclick = () => act(() => api('POST', '/api/server/start'), 'Starting…');
$('#btn-stop').onclick = async () => { if (await modal('Stop the server?', '<p>Players will be disconnected. The world is saved first.</p>', 'Stop')) act(() => api('POST', '/api/server/stop'), 'Stopped'); };
$('#btn-restart').onclick = async () => { if (await modal('Restart the server?', '<p>Players will be disconnected for a few minutes.</p>', 'Restart')) act(() => api('POST', '/api/server/restart'), 'Restarting…'); };
$('#btn-kill').onclick = async () => { if (await modal('Kill the server?', '<p>Stops it immediately <strong>without saving</strong>. Only use this if it is stuck.</p>', 'Kill', true)) act(() => api('POST', '/api/server/kill'), 'Killed'); };
$('#btn-save-settings').onclick = () => act(() => api('POST', '/api/settings', {
  autoRestart: $('#set-autorestart').checked, dailyBackup: $('#set-daily').checked, memory: $('#set-memory').value.trim().toUpperCase(),
}), 'Settings saved');
$('#crash-show').onclick = () => {
  const c = S.server.lastCrash && S.server.lastCrash.report;
  modal('Crash report', c ? `<p class="muted mono small">${esc(c.file)}</p><pre class="box">${esc(c.text)}</pre>` : '<p>No crash report file was written. Check the console for the last lines before it stopped.</p>', '');
};

// ---- console ------------------------------------------------------------------------------------
let seq = 0, consoleTimer = null;
async function pollConsole() {
  clearTimeout(consoleTimer);
  if (tab !== 'console') return;
  try {
    const r = await api('GET', '/api/console?after=' + seq);
    if (r.seq < seq) { seq = 0; $('#console').textContent = ''; }
    const box = $('#console');
    const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
    const frag = document.createDocumentFragment();
    for (const l of r.lines) {
      const div = document.createElement('div');
      let cls = 'l-' + l.k;
      if (l.k === 'log') cls = /\/(ERROR|FATAL)\]|\[(ERROR|FATAL)\]/.test(l.t) ? 'l-err' : /\/WARN\]|\[WARN\]/.test(l.t) ? 'l-warn' : '';
      div.className = cls; div.textContent = l.t; frag.appendChild(div);
      seq = l.n;
    }
    box.appendChild(frag);
    while (box.childNodes.length > 2500) box.removeChild(box.firstChild);
    if (stick) box.scrollTop = box.scrollHeight;
  } catch { /* retry */ }
  consoleTimer = setTimeout(pollConsole, 1000);
}
$('#console-form').onsubmit = async (e) => {
  e.preventDefault();
  const cmd = $('#console-cmd').value.trim(); if (!cmd) return;
  $('#console-cmd').value = '';
  try { await api('POST', '/api/console', { command: cmd }); } catch (err) { toast(err.message, true); }
  pollConsole();
};
$$('[data-cmd]').forEach((b) => { b.onclick = () => api('POST', '/api/console', { command: b.dataset.cmd }).then(pollConsole).catch((e) => toast(e.message, true)); });

// ---- players -------------------------------------------------------------------------------------
async function renderPlayers() {
  let p; try { p = await api('GET', '/api/players'); } catch { return; }
  const ops = new Set(p.ops);
  $('#online').innerHTML = p.online.length ? p.online.map((n) => `<li><span>${esc(n)}${ops.has(n) ? '<span class="tag">op</span>' : ''}</span>
    <button class="small ghost" data-p="kick" data-n="${esc(n)}">Kick</button></li>`).join('') : '<li class="muted">Nobody is online</li>';
  $('#whitelist').innerHTML = p.whitelist.length ? p.whitelist.map((n) => `<li><span>${esc(n)}${ops.has(n) ? '<span class="tag">op</span>' : ''}</span><span>
    <button class="small ghost" data-p="${ops.has(n) ? 'deop' : 'op'}" data-n="${esc(n)}">${ops.has(n) ? 'Remove op' : 'Make op'}</button>
    <button class="small ghost" data-p="whitelist-remove" data-n="${esc(n)}">Remove</button></span></li>`).join('') : '<li class="muted">Empty: add your Minecraft names</li>';
}
$('#tab-players').onclick = (e) => {
  const b = e.target.closest('[data-p]'); if (!b) return;
  act(() => api('POST', '/api/players', { action: b.dataset.p, name: b.dataset.n }), 'Done').then(renderPlayers);
};
$('#wl-form').onsubmit = (e) => {
  e.preventDefault();
  const name = $('#wl-name').value.trim(); if (!name) return;
  act(() => api('POST', '/api/players', { action: 'whitelist-add', name }), `${name} added`).then(() => { $('#wl-name').value = ''; renderPlayers(); });
};

// ---- backups -------------------------------------------------------------------------------------
async function renderBackups() {
  let r; try { r = await api('GET', '/api/backups'); } catch { return; }
  $('#btn-backup').disabled = !!S.server.busy;
  $('#backups').innerHTML = '<tr><th>When</th><th>Type</th><th>Size</th><th></th></tr>' + (r.backups.length ? r.backups.map((b) => `<tr>
    <td>${when(b.at)} <span class="muted small">${ago(b.at)}</span></td><td>${esc(b.kind)}${b.note ? ' <span class="muted mono small">' + esc(b.note) + '</span>' : ''}</td><td>${mb(b.size)}</td>
    <td class="actions"><a href="/api/backups/download?name=${encodeURIComponent(b.name)}"><button class="small ghost">Download</button></a>
    <button class="small ghost" data-b="restore" data-n="${esc(b.name)}">Restore</button>
    <button class="small ghost" data-b="delete" data-n="${esc(b.name)}">Delete</button></td></tr>`).join('') : '<tr><td colspan="4" class="muted">No backups yet</td></tr>');
}
$('#btn-backup').onclick = () => act(() => api('POST', '/api/backups'), 'Backup done').then(renderBackups);
$('#backups').onclick = async (e) => {
  const b = e.target.closest('[data-b]'); if (!b) return;
  const n = b.dataset.n;
  if (b.dataset.b === 'restore' && await modal('Restore this backup?', `<p>The server stops, the current world is backed up, then <span class="mono">${esc(n)}</span> replaces it. Everything since that backup is lost.</p>`, 'Restore', true)) {
    act(() => api('POST', '/api/backups/restore', { name: n }), 'Restored').then(renderBackups);
  }
  if (b.dataset.b === 'delete' && await modal('Delete this backup?', `<p class="mono">${esc(n)}</p>`, 'Delete', true)) {
    act(() => api('POST', '/api/backups/delete', { name: n }), 'Deleted').then(renderBackups);
  }
};

// ---- updates -------------------------------------------------------------------------------------
let U = null, updTimer = null;
async function renderUpdates() {
  clearTimeout(updTimer);
  try { U = await api('GET', '/api/update'); } catch { return; }
  const j = U.jobDetail;
  const active = j && ['checking', 'applying', 'rolling-back'].includes(j.phase);
  $('#upd-versions').innerHTML = `<dt>Installed</dt><dd>${U.applied ? `<span class="mono">${short(U.applied.sha)}</span> · ${esc(U.applied.message)} <span class="muted">(${when(U.applied.date)})</span>` : 'nothing yet'}</dd>`
    + `<dt>Latest</dt><dd>${U.latest ? `<span class="mono">${short(U.latest.sha)}</span> · ${esc(U.latest.message)} <span class="muted">(${when(U.latest.date)})</span>` : '–'}`
    + `${U.updateAvailable ? ' <span class="chip add">new</span>' : U.latest ? ' <span class="muted small">up to date</span>' : ''}</dd>`;
  $('#btn-check').disabled = active || !!S.server.busy;
  $('#btn-check').textContent = U.applied ? 'Check & test update' : 'Install pack';
  $('#btn-rollback').disabled = active || !U.canRollback;

  const jobEl = $('#job');
  if (j && j.phase !== 'ready' && j.phase !== 'cancelled') {
    jobEl.hidden = false;
    const title = { checking: 'Checking update', applying: 'Installing update', 'rolling-back': 'Rolling back', done: 'Finished', failed: 'Failed' }[j.phase] || j.phase;
    jobEl.innerHTML = `<div class="row between"><h2>${active ? '<span class="spinner"></span>' : ''}${esc(title)} ${j.target ? '<span class="mono muted">' + short(j.target.sha) + '</span>' : ''}</h2>
      ${j.phase === 'checking' ? '<button class="small ghost" id="job-cancel">Cancel</button>' : ''}</div>
      ${j.error ? `<p class="error">${esc(j.error)}</p>` : ''}
      <div class="joblog mono">${j.log.slice(-60).map((l) => `<div><span class="muted">${new Date(l.t).toLocaleTimeString()}</span> ${esc(l.text)}</div>`).join('')}</div>`;
    const jl = $('.joblog', jobEl); jl.scrollTop = jl.scrollHeight;
    const c = $('#job-cancel'); if (c) c.onclick = () => act(() => api('POST', '/api/update/cancel'), 'Cancelled');
  } else jobEl.hidden = true;

  const rep = $('#report');
  if (j && j.phase === 'ready' && j.report) { rep.hidden = false; rep.innerHTML = reportHtml(j.report); bindReport(j.report); }
  else rep.hidden = true;

  $('#history').innerHTML = '<tr><th>When</th><th>Version</th><th>Result</th></tr>' + (U.history.length ? U.history.map((h) => `<tr>
    <td>${when(h.appliedAt)}</td><td><span class="mono">${short(h.sha)}</span> ${esc(h.message)}</td><td>${esc(h.verdict)}${h.forced ? ' (forced)' : ''}</td></tr>`).join('') : '<tr><td colspan="3" class="muted">No updates installed yet</td></tr>');
  if (active || (j && j.phase === 'checking')) updTimer = setTimeout(() => { if (tab === 'updates') refresh(); }, 2000);
}

const LEVEL_TEXT = { critical: 'critical', warning: 'warning', notice: 'notice', info: 'info' };
function finding(f) {
  return `<div class="finding ${f.level}"><span class="lvl">${LEVEL_TEXT[f.level] || f.level}</span><strong>${esc(f.mod)}</strong> ${esc(f.text)}
    ${f.details && f.details.length ? `<details><summary>${f.details.length + (f.more || 0)} files</summary><pre>${esc(f.details.join('\n'))}${f.more ? '\n… and ' + f.more + ' more' : ''}</pre></details>` : ''}</div>`;
}
function reportHtml(r) {
  const V = {
    safe: ['SAFE', 'No world-generation changes, no removed content, and the server booted fine with the new mods.'],
    review: ['REVIEW', 'The server booted fine, but this update changes world generation or removes content. Read the findings below before approving.'],
    blocked: ['BLOCKED', 'The new mod set did not pass the checks (boot test failed or a hard incompatibility). Installing it would likely break the server.'],
  }[r.verdict];
  const order = { critical: 0, warning: 1, notice: 2, info: 3 };
  const wg = [...r.worldgen].sort((a, b) => order[a.level] - order[b.level]);
  const chips = (arr, cls, f) => arr.length ? `<div class="chips">${arr.map((m) => `<span class="chip ${cls}">${esc(f(m))}</span>`).join('')}</div>` : '<p class="muted small">none</p>';
  const b = r.boot || {};
  return `
  <div class="verdict ${r.verdict}"><span class="big">${V[0]}</span><div><strong>${r.from ? `Update ${short(r.from.sha)} → ${short(r.to.sha)}` : `Install pack ${short(r.to.sha)}`}</strong>
    <div>${V[1]}</div>${r.world ? '' : '<div class="muted small">There is no world yet, so world-generation changes do not matter for this install.</div>'}</div></div>

  <div class="card">
    ${r.commits.length ? `<h3>Pack changes (${r.commits.length} commits)</h3><ul class="list">${r.commits.map((c) => `<li><span>${esc(c.message)}</span><span class="muted small">${esc(c.author)} · ${ago(c.date)}</span></li>`).join('')}</ul>` : ''}
    <h3>Mods: ${r.mods.added.length} added · ${r.mods.updated.length} updated · ${r.mods.removed.length} removed · ${r.mods.unchanged} unchanged (${r.mods.total} on server)</h3>
    ${r.mods.added.length ? '<p class="small muted">Added</p>' + chips(r.mods.added, 'add', (m) => m.title + (m.version ? ' ' + m.version : '')) : ''}
    ${r.mods.updated.length ? '<p class="small muted">Updated</p>' + chips(r.mods.updated, 'upd', (m) => `${m.title} ${m.from || '?'} → ${m.to || '?'}`) : ''}
    ${r.mods.removed.length ? '<p class="small muted">Removed</p>' + chips(r.mods.removed, 'del', (m) => m.title) : ''}
    ${r.loader.from && r.loader.from !== r.loader.to ? `<p>NeoForge ${esc(r.loader.from)} → <strong>${esc(r.loader.to)}</strong></p>` : ''}
  </div>

  <div class="card">
    <h3>World generation</h3>
    ${!wg.length ? '<p>No changes to world generation.</p>'
      : wg.every((f) => f.level === 'info') ? `<details><summary>${wg.length} findings, which don't matter for a brand-new world</summary>${wg.map(finding).join('')}</details>`
      : wg.map(finding).join('')}
    ${r.content.length ? '<h3>Removed content</h3>' + r.content.map(finding).join('') : ''}
    ${r.kubejs.length ? `<h3>KubeJS</h3><ul class="list">${r.kubejs.map((k) => `<li><span class="mono small">${esc(k.file)}</span><span class="small ${k.worldgen ? 'error' : 'muted'}">${esc(k.state)}${k.worldgen ? ' · world gen' : ''}</span></li>`).join('')}</ul>` : ''}
    ${r.include.length ? `<h3>Pack files</h3><ul class="list">${r.include.map((i) => `<li><span class="mono small">${esc(i.path)}</span><span class="muted small">changed</span></li>`).join('')}</ul>` : ''}
  </div>

  <div class="card">
    <h3>Boot test</h3>
    ${b.ok ? `<p>✔ Started on a throwaway world in ${b.seconds}s and shut down cleanly.</p>` : `<p class="error">✘ The server did not start (${b.seconds || 0}s).</p>`}
    ${b.crash ? `<details open><summary>Crash report</summary><pre>${esc(b.crash)}</pre></details>` : ''}
    ${b.hints && b.hints.length ? `<details open><summary>Loading problems</summary><pre>${esc(b.hints.join('\n'))}</pre></details>` : ''}
    ${b.tail && b.tail.length ? `<details><summary>Last log lines</summary><pre>${esc(b.tail.join('\n'))}</pre></details>` : ''}
    ${b.errorCount ? `<details><summary>${b.errorCount} error lines in the log (modded servers always log some; usually harmless when it boots)</summary><pre>${esc(b.errorLines.join('\n'))}</pre></details>` : ''}
    <h3>Compatibility</h3>
    ${r.compat.errors.length ? r.compat.errors.map((e) => finding({ level: 'critical', mod: e.mod, text: e.text })).join('') : '<p>✔ All required dependencies are present, no duplicates.</p>'}
    ${r.compat.warnings.length ? `<details><summary>${r.compat.warnings.length} version warnings</summary><pre>${esc(r.compat.warnings.map((w) => w.mod + ': ' + w.text).join('\n'))}</pre></details>` : ''}
  </div>

  <div class="card">
    <h3>Client-side mods</h3>
    <p class="small">${r.excluded.length} client-only mods are left off the server.</p>
    <details><summary>Show them</summary><pre>${esc(r.excluded.map((m) => `${m.title}  (${m.reason})`).join('\n'))}</pre></details>
    ${r.clientHints.length ? `<p class="small" style="margin-top:12px">These look client-only but are marked as server-compatible. They are installed (the boot test passed with them); you can exclude them and check again:</p>
      <ul class="list">${r.clientHints.map((h) => `<li><span>${esc(h.title)} <span class="muted small">${esc(h.hint)}</span></span><button class="small ghost" data-excl="${esc(h.key)}" data-title="${esc(h.title)}">Exclude</button></li>`).join('')}</ul>` : ''}
    ${r.extras.length ? `<h3>Server-only extras</h3><ul class="list">${r.extras.map((e) => `<li><span>${esc(e.title)} <span class="muted small">${esc(e.version)}</span></span><span class="muted small">${esc(e.reason)}</span></li>`).join('')}</ul>` : ''}
  </div>

  <div class="card row between wrap gap">
    <span class="muted small">${r.world ? 'Approving backs up the world, stops the server, installs, and starts it again. The old version is kept for rollback.' : 'Approving installs the pack and starts the server, which generates a fresh world.'}</span>
    <div class="row gap">
      <button id="rep-cancel" class="ghost">Cancel update</button>
      ${r.verdict === 'blocked' ? '<button id="rep-force" class="danger">Force install…</button>' : `<button id="rep-approve" class="primary">${r.from ? 'Approve & install' : 'Install & start'}</button>`}
    </div>
  </div>`;
}
function bindReport(r) {
  const c = $('#rep-cancel'); if (c) c.onclick = () => act(() => api('POST', '/api/update/cancel'), 'Update cancelled');
  const a = $('#rep-approve');
  if (a) a.onclick = async () => {
    if (r.verdict === 'review' && !await modal('Approve with world changes?', '<p>This update changes world generation and/or removes content (see the report). A backup is taken first, so you can restore it if something looks wrong.</p>', 'Approve & install')) return;
    act(() => api('POST', '/api/update/approve', {}), 'Installing…');
  };
  const f = $('#rep-force');
  if (f) f.onclick = async () => {
    if (await modal('Force a blocked update?', '<p>The checks failed. The server will most likely not start. A backup is taken first. Type <strong>force</strong> to continue.</p><input id="force-text" autocomplete="off">', 'Force install', true)
      && $('#force-text').value.trim() === 'force') act(() => api('POST', '/api/update/approve', { force: true }), 'Installing…');
  };
  $$('[data-excl]').forEach((b) => { b.onclick = () => act(() => api('POST', '/api/update/exclude', { key: b.dataset.excl, title: b.dataset.title, exclude: true }), 'Excluded. Run the check again to apply.'); });
}
$('#btn-check').onclick = () => act(() => api('POST', '/api/update/check'), 'Checking…');
$('#btn-rollback').onclick = async () => {
  if (await modal('Roll back?', '<p>Puts the previous mod set back (the world is backed up first). Blocks from mods that were added since may disappear.</p>', 'Roll back', true)) act(() => api('POST', '/api/update/rollback'), 'Rolling back…');
};

// ---- start --------------------------------------------------------------------------------------
let mainTimer = null;
async function start() {
  $('#app').hidden = false;
  setTab(tab);
  clearInterval(mainTimer);
  mainTimer = setInterval(refresh, 4000);
}
api('GET', '/api/status').then(() => start()).catch(() => {});
