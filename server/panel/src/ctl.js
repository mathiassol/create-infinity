'use strict';
// Command-line access to the panel API from inside the pod:
//   cloudify exec mc -- /data/runtime/node-v22.12.0-linux-x64/bin/node /data/panel/src/ctl.js <GET|POST> <path> [json]
// e.g. ... ctl.js GET /api/status      ... ctl.js POST /api/update/check
const [method = 'GET', p = '/api/status', body] = process.argv.slice(2);
const base = `http://127.0.0.1:${process.env.PANEL_PORT || 8080}`;
(async () => {
  const login = await fetch(base + '/api/login', { method: 'POST', body: JSON.stringify({ password: process.env.PANEL_PASSWORD || '' }) });
  if (!login.ok) throw new Error('login failed: ' + (await login.text()));
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const r = await fetch(base + p, { method, headers: { cookie, 'X-Panel': '1', 'Content-Type': 'application/json' }, body: method === 'POST' ? body || '{}' : undefined });
  const text = await r.text();
  try { console.log(JSON.stringify(JSON.parse(text), null, 2)); } catch { console.log(text); }
  if (!r.ok) process.exit(1);
})().catch((e) => { console.error(e.message); process.exit(1); });
