'use strict';
// Minimal Minecraft RCON client with one persistent connection and a command queue.
const net = require('net');

class Rcon {
  constructor(host, port, password) {
    Object.assign(this, { host, port, password });
    this.sock = null; this.ready = null; this.id = 10; this.pending = new Map(); this.buf = Buffer.alloc(0);
    this.queue = Promise.resolve();
  }

  _packet(id, type, body) {
    const b = Buffer.from(body, 'utf8');
    const p = Buffer.alloc(14 + b.length);
    p.writeInt32LE(10 + b.length, 0); p.writeInt32LE(id, 4); p.writeInt32LE(type, 8);
    b.copy(p, 12);
    return p;
  }

  _connect() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const sock = net.connect(this.port, this.host);
      sock.setTimeout(10 * 60e3); // idle connections are closed after 10 min and reopened on demand
      this.sock = sock;
      this.buf = Buffer.alloc(0);
      const fail = (e) => {
        reject(e);
        if (this.sock !== sock) return; // a stale socket must not touch the current connection
        this.sock = null; this.ready = null;
        for (const p of this.pending.values()) p.reject(e);
        this.pending.clear();
      };
      sock.on('error', fail);
      sock.on('timeout', () => sock.destroy(new Error('rcon idle timeout')));
      sock.on('close', () => fail(new Error('rcon closed')));
      sock.on('data', (d) => { if (this.sock === sock) this._onData(d); });
      sock.on('connect', () => {
        this.pending.set(1, {
          parts: [], resolve: () => resolve(), reject,
          auth: true,
        });
        sock.write(this._packet(1, 3, this.password));
      });
    });
    return this.ready;
  }

  _onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 4) {
      const len = this.buf.readInt32LE(0);
      if (this.buf.length < 4 + len) return;
      const id = this.buf.readInt32LE(4);
      const body = this.buf.toString('utf8', 12, 4 + len - 2);
      this.buf = this.buf.subarray(4 + len);
      if (id === -1) { const p = this.pending.get(1); this.pending.delete(1); if (p) p.reject(new Error('rcon auth failed')); continue; }
      const p = this.pending.get(id);
      if (p && p.auth) { this.pending.delete(id); p.resolve(); continue; }
      if (p) { p.parts.push(body); continue; }
      const cmd = this.pending.get(id - 1); // terminator packet: command id + 1
      if (cmd) { this.pending.delete(id - 1); cmd.resolve(cmd.parts.join('')); }
    }
  }

  command(cmd, timeoutMs = 20000) {
    const run = async () => {
      await this._connect();
      const id = (this.id += 2);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { this.pending.delete(id); reject(new Error('rcon command timed out')); }, timeoutMs);
        this.pending.set(id, { parts: [], resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
        this.sock.write(this._packet(id, 2, cmd));
        this.sock.write(this._packet(id + 1, 0, ''));
      });
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  close() { if (this.sock) this.sock.destroy(); this.sock = null; this.ready = null; }
}

// Strip Minecraft § formatting codes.
const clean = (s) => String(s).replace(/§./g, '');

module.exports = { Rcon, clean };
