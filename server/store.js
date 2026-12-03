'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

function recBytes(rec) {
  if (rec.bytes) return rec.bytes;
  try { return Buffer.byteLength(JSON.stringify(rec)); } catch (e) { return 0; }
}

/* graceMs: entries that expired less than this long ago are kept (stale-while-cached: the per-tournament refresh gate serves
   records past their TTL for up to REFRESH_HOURS, so they must not be swept the moment the TTL passes). Under cap pressure the
   oldest-used entries still go first, expired or not. */
function pickEvictions(entries, totalBytes, cap, incomingBytes, keepKey, graceMs = 0, nowMs = Date.now()) {
  const now = nowMs;
  let bytes = totalBytes;
  const del = [];
  const gone = new Set();
  for (const e of entries) {
    if (e.key === keepKey) continue;
    if (e.exp && e.exp + graceMs < now) { del.push(e.key); gone.add(e.key); bytes -= e.bytes || 0; }
  }
  if (bytes + incomingBytes <= cap) return del;
  const rest = entries.filter(e => e.key !== keepKey && !gone.has(e.key)).sort((a, b) => (a.at || 0) - (b.at || 0));
  const target = Math.floor(cap * 0.9);
  for (const e of rest) {
    if (bytes + incomingBytes <= target) break;
    del.push(e.key);
    bytes -= e.bytes || 0;
  }
  return del;
}

function isSafeKey(key) {
  return typeof key === 'string' && /^[tgrpfh]:[0-9]+(?::[0-9]+)?$/.test(key);
}

function fileName(key) {
  if (!isSafeKey(key)) throw new Error('bad cache key');
  return key.replace(/:/g, '_') + '.json';
}

function isFinishedGame(key, d) {
  if (!key || key[0] !== 'g' || !d || typeof d !== 'object') return false;
  if (d.ended) return true;
  if (d.gamedata && (d.gamedata.phase === 'finished' || d.gamedata.ended)) return true;
  if (!d.gamedata && d.game_id != null && (d.phase === 'finished' || d.end_time)) return true; // termination-api shape (1.5.1)
  return false;
}

// Rating histories (key h:<playerId>, added in 1.3.0). Past rows never change; new games only append. A week is plenty.
const HISTORY_TTL = (Number(process.env.HISTORY_TTL_HOURS) > 0 ? Number(process.env.HISTORY_TTL_HOURS) : 24 * 7) * 3600e3;

function ttlFor(key, d) {
  if (key && key.startsWith('g:') && isFinishedGame(key, d)) return Infinity;
  if (key && (key.startsWith('t:') || key.startsWith('r:'))) return 5 * 60e3;
  if (key && key.startsWith('h:')) return HISTORY_TTL;
  return 10 * 60e3;
}

async function writeAtomic(file, body) {
  const tmp = file + '.tmp.' + process.pid + '.' + Math.random().toString(36).slice(2, 8);
  await fsp.writeFile(tmp, body);
  await fsp.rename(tmp, file);
}

function createStore(dataDir, opts = {}) {
  const cap = Number(opts.cap) > 0 ? Number(opts.cap) : 10 * 1024 * 1024 * 1024;
  const clock = typeof opts.now === 'function' ? opts.now : Date.now; // injectable for tests
  const graceMs = Number(opts.staleGraceMs) > 0 ? Number(opts.staleGraceMs) : 0;
  const kvDir = path.join(dataDir, 'kv');
  const index = new Map(); // key -> { key, exp, at, ts, bytes }  (ts = when the record was stored; `at` is also bumped by reads)
  let bytes = 0;
  let ready = null;

  async function load() {
    await fsp.mkdir(kvDir, { recursive: true });
    await fsp.mkdir(path.join(dataDir, 'crawls'), { recursive: true });
    let names = [];
    try { names = await fsp.readdir(kvDir); } catch (e) { names = []; }
    bytes = 0;
    index.clear();
    for (const name of names) {
      if (!name.endsWith('.json') || name.includes('.tmp.')) continue;
      const file = path.join(kvDir, name);
      try {
        const raw = await fsp.readFile(file, 'utf8');
        const rec = JSON.parse(raw);
        if (!rec || !isSafeKey(rec.key)) continue;
        const b = Buffer.byteLength(raw);
        index.set(rec.key, { key: rec.key, exp: rec.exp || 0, at: rec.at || 0, ts: rec.ts || rec.at || 0, bytes: b, etag: rec.etag || null });
        bytes += b;
      } catch (e) {
        try { await fsp.unlink(file); } catch (err) {}
      }
    }
    return { count: index.size, bytes };
  }

  function readyP() {
    if (!ready) ready = load();
    return ready;
  }

  function fileOf(key) { return path.join(kvDir, fileName(key)); }

  function isFresh(meta, now = clock()) {
    if (!meta) return false;
    if (!meta.exp) return true;
    return meta.exp > now;
  }

  async function evict(incomingBytes, keepKey) {
    const entries = [...index.values()];
    const keys = pickEvictions(entries, bytes, cap, incomingBytes, keepKey, graceMs, clock());
    for (const k of keys) await remove(k);
    return keys;
  }

  async function remove(key) {
    const meta = index.get(key);
    if (!meta) return;
    index.delete(key);
    bytes -= meta.bytes || 0;
    if (bytes < 0) bytes = 0;
    try { await fsp.unlink(fileOf(key)); } catch (e) {}
  }

  async function get(key, optsGet = {}) {
    await readyP();
    if (!isSafeKey(key)) return null;
    const meta = index.get(key);
    if (!meta) return null;
    const now = clock();
    if (!optsGet.peek && !isFresh(meta, now)) {
      await remove(key);
      return null;
    }
    try {
      const raw = await fsp.readFile(fileOf(key), 'utf8');
      const rec = JSON.parse(raw);
      if (!optsGet.peek) {
        rec.at = now;
        meta.at = now;
        // LRU touch is best-effort; skip rewrite on busy disk
        writeAtomic(fileOf(key), JSON.stringify(rec)).catch(() => {});
      }
      return rec;
    } catch (e) {
      await remove(key);
      return null;
    }
  }

  /* opts.etag: the OGS ETag of this body (termination-api games), kept with the record for a conditional re-check (If-None-Match). */
  async function put(key, d, ttl, opts = {}) {
    await readyP();
    if (!isSafeKey(key)) throw new Error('bad cache key');
    if (ttl == null) ttl = ttlFor(key, d);
    const existing = index.get(key);
    if (existing) {
      const prev = await get(key, { peek: true });
      if (prev && isFinishedGame(key, prev.d) && isFinishedGame(key, d)) {
        existing.at = clock();
        return { key, d: prev.d, exp: 0, at: existing.at, ts: existing.ts, bytes: existing.bytes, immutable: true };
      }
    }
    const t = clock();
    const rec = { key, d, exp: ttl === Infinity ? 0 : t + ttl, at: t, ts: t };
    if (opts.etag) rec.etag = String(opts.etag);
    const body = JSON.stringify(rec);
    rec.bytes = Buffer.byteLength(body);
    await evict(rec.bytes, key);
    try {
      await writeAtomic(fileOf(key), body);
    } catch (e) {
      await evict(rec.bytes * 2, key);
      await writeAtomic(fileOf(key), body);
    }
    if (existing) bytes -= existing.bytes || 0;
    index.set(key, { key, exp: rec.exp, at: rec.at, ts: rec.ts, bytes: rec.bytes, etag: rec.etag || null });
    bytes += rec.bytes;
    return rec;
  }

  async function hasFresh(key) {
    await readyP();
    const meta = index.get(key);
    return isFresh(meta);
  }

  /* has: a record exists, however old (what the refresh gate serves). info: its index entry { exp, ts, ... } or null. */
  async function has(key) {
    await readyP();
    return index.has(key);
  }
  function info(key) { return index.get(key) || null; }

  function stats() {
    return { bytes, count: index.size, cap, dir: dataDir };
  }

  async function clear() {
    await readyP();
    for (const key of [...index.keys()]) await remove(key);
  }

  return {
    ready: readyP,
    get,
    put,
    remove,
    hasFresh,
    has,
    info,
    isFresh,
    now: clock,
    stats,
    clear,
    evict,
    ttlFor,
    pickEvictions,
    isFinishedGame,
    isSafeKey,
    cap: () => cap,
    setCap(n) { opts.cap = n; },
    _index: index
  };
}

module.exports = { createStore, pickEvictions, ttlFor, isFinishedGame, isSafeKey, writeAtomic };
