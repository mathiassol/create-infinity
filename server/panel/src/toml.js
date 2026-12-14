'use strict';
// Small TOML parser covering what mods.toml files use: tables, arrays of tables, dotted/quoted keys,
// strings (basic, literal, multi-line), numbers, booleans, arrays and inline tables.

function parse(src) {
  const root = {};
  let cur = root;
  let i = 0;
  const n = src.length;

  const err = (m) => { throw new Error(`toml: ${m} at ${i}`); };
  const ws = () => { while (i < n && (src[i] === ' ' || src[i] === '\t')) i++; };
  const wsnl = () => {
    for (;;) {
      while (i < n && /[ \t\r\n]/.test(src[i])) i++;
      if (src[i] === '#') { while (i < n && src[i] !== '\n') i++; continue; }
      break;
    }
  };
  const eol = () => { ws(); if (src[i] === '#') while (i < n && src[i] !== '\n') i++; };

  function str() {
    if (src.startsWith('"""', i)) {
      i += 3; if (src[i] === '\r') i++; if (src[i] === '\n') i++;
      let s = '';
      while (i < n && !src.startsWith('"""', i)) {
        if (src[i] === '\\') { s += esc(); continue; }
        s += src[i++];
      }
      i += 3; return s;
    }
    if (src.startsWith("'''", i)) {
      i += 3; if (src[i] === '\r') i++; if (src[i] === '\n') i++;
      const end = src.indexOf("'''", i); if (end < 0) err('unterminated string');
      const s = src.slice(i, end); i = end + 3; return s;
    }
    if (src[i] === "'") {
      const end = src.indexOf("'", i + 1); if (end < 0) err('unterminated string');
      const s = src.slice(i + 1, end); i = end + 1; return s;
    }
    i++; let s = '';
    while (i < n && src[i] !== '"') {
      if (src[i] === '\n') err('newline in string');
      if (src[i] === '\\') { s += esc(); continue; }
      s += src[i++];
    }
    i++; return s;
  }
  function esc() {
    i++; const c = src[i++];
    switch (c) {
      case 'n': return '\n'; case 't': return '\t'; case 'r': return '\r';
      case '"': return '"'; case '\\': return '\\'; case 'b': return '\b'; case 'f': return '\f';
      case 'u': { const h = src.substr(i, 4); i += 4; return String.fromCharCode(parseInt(h, 16)); }
      case 'U': { const h = src.substr(i, 8); i += 8; return String.fromCodePoint(parseInt(h, 16)); }
      case '\r': case '\n': while (i < n && /[ \t\r\n]/.test(src[i])) i++; return '';
      default: return c;
    }
  }
  function key() {
    const parts = [];
    for (;;) {
      ws();
      if (src[i] === '"' || src[i] === "'") parts.push(str());
      else {
        const m = /^[A-Za-z0-9_\-${}]+/.exec(src.slice(i, i + 200));
        if (!m) err('bad key');
        parts.push(m[0]); i += m[0].length;
      }
      ws();
      if (src[i] === '.') { i++; continue; }
      return parts;
    }
  }
  function value() {
    ws();
    const c = src[i];
    if (c === '"' || c === "'") return str();
    if (c === '[') {
      i++; const arr = [];
      for (;;) {
        wsnl();
        if (src[i] === ']') { i++; return arr; }
        arr.push(value());
        wsnl();
        if (src[i] === ',') { i++; continue; }
        if (src[i] === ']') { i++; return arr; }
        err('bad array');
      }
    }
    if (c === '{') {
      i++; const obj = {};
      for (;;) {
        ws();
        if (src[i] === '}') { i++; return obj; }
        const k = key(); ws(); if (src[i] !== '=') err('expected ='); i++;
        setPath(obj, k, value());
        ws();
        if (src[i] === ',') { i++; continue; }
        if (src[i] === '}') { i++; return obj; }
        err('bad inline table');
      }
    }
    const m = /^[^\s,\]}#]+/.exec(src.slice(i, i + 100));
    if (!m) err('bad value');
    i += m[0].length;
    const t = m[0];
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (/^[+-]?\d[\d_]*$/.test(t)) return parseInt(t.replace(/_/g, ''), 10);
    if (/^[+-]?[\d_]+(\.[\d_]+)?([eE][+-]?\d+)?$/.test(t)) return parseFloat(t.replace(/_/g, ''));
    return t; // dates and anything else: keep the text
  }
  function setPath(obj, parts, v) {
    let o = obj;
    for (let k = 0; k < parts.length - 1; k++) {
      if (typeof o[parts[k]] !== 'object' || o[parts[k]] === null) o[parts[k]] = {};
      o = o[parts[k]];
      if (Array.isArray(o)) o = o[o.length - 1];
    }
    o[parts[parts.length - 1]] = v;
  }
  function table(parts, isArray) {
    let o = root;
    for (let k = 0; k < parts.length; k++) {
      const last = k === parts.length - 1;
      const p = parts[k];
      if (last && isArray) {
        if (!Array.isArray(o[p])) o[p] = [];
        const t = {}; o[p].push(t); return t;
      }
      if (o[p] === undefined) o[p] = {};
      o = o[p];
      if (Array.isArray(o)) o = o[o.length - 1];
    }
    return o;
  }

  while (i < n) {
    wsnl();
    if (i >= n) break;
    if (src[i] === '[') {
      const isArray = src[i + 1] === '[';
      i += isArray ? 2 : 1;
      const k = key();
      ws(); i += isArray ? 2 : 1;
      cur = table(k, isArray);
      eol();
      continue;
    }
    const k = key();
    ws(); if (src[i] !== '=') err('expected =');
    i++;
    setPath(cur, k, value());
    eol();
  }
  return root;
}

module.exports = { parse };
