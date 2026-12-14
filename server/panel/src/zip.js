'use strict';
// Minimal ZIP reader (enough for mod jars): list entries with CRC/size, read single entries.
const zlib = require('zlib');

class Zip {
  constructor(buf) {
    this.buf = buf;
    this.entries = new Map(); // name -> {name, method, crc, csize, size, offset}
    this._readCentral();
  }

  _readCentral() {
    const b = this.buf;
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) {
      if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip file');
    let count = b.readUInt16LE(eocd + 10);
    let cdOffset = b.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdOffset === 0xffffffff) { // ZIP64
      const loc = eocd - 20;
      if (loc >= 0 && b.readUInt32LE(loc) === 0x07064b50) {
        const z64 = Number(b.readBigUInt64LE(loc + 8));
        if (b.readUInt32LE(z64) === 0x06064b50) {
          count = Number(b.readBigUInt64LE(z64 + 32));
          cdOffset = Number(b.readBigUInt64LE(z64 + 48));
        }
      }
    }
    let p = cdOffset;
    for (let n = 0; n < count && p + 46 <= b.length; n++) {
      if (b.readUInt32LE(p) !== 0x02014b50) break;
      const method = b.readUInt16LE(p + 10);
      const crc = b.readUInt32LE(p + 16);
      let csize = b.readUInt32LE(p + 20);
      let size = b.readUInt32LE(p + 24);
      const nameLen = b.readUInt16LE(p + 28);
      const extraLen = b.readUInt16LE(p + 30);
      const commentLen = b.readUInt16LE(p + 32);
      let offset = b.readUInt32LE(p + 42);
      const name = b.toString('utf8', p + 46, p + 46 + nameLen);
      if (csize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) {
        let e = p + 46 + nameLen;
        const end = e + extraLen;
        while (e + 4 <= end) {
          const id = b.readUInt16LE(e), len = b.readUInt16LE(e + 2);
          if (id === 1) {
            let q = e + 4;
            if (size === 0xffffffff) { size = Number(b.readBigUInt64LE(q)); q += 8; }
            if (csize === 0xffffffff) { csize = Number(b.readBigUInt64LE(q)); q += 8; }
            if (offset === 0xffffffff) { offset = Number(b.readBigUInt64LE(q)); }
          }
          e += 4 + len;
        }
      }
      if (!name.endsWith('/')) this.entries.set(name, { name, method, crc, csize, size, offset });
      p += 46 + nameLen + extraLen + commentLen;
    }
  }

  names() { return [...this.entries.keys()]; }
  has(name) { return this.entries.has(name); }

  read(name) {
    const e = this.entries.get(name);
    if (!e) return null;
    const b = this.buf;
    if (b.readUInt32LE(e.offset) !== 0x04034b50) throw new Error('bad local header for ' + name);
    const start = e.offset + 30 + b.readUInt16LE(e.offset + 26) + b.readUInt16LE(e.offset + 28);
    const data = b.subarray(start, start + e.csize);
    if (e.method === 0) return Buffer.from(data);
    if (e.method === 8) return zlib.inflateRawSync(data);
    throw new Error(`unsupported compression ${e.method} for ${name}`);
  }

  readText(name) { const d = this.read(name); return d ? d.toString('utf8') : null; }
}

module.exports = { Zip };
