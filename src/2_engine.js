/* ===================== ENGINE (no DOM; also runs under node for testing) ===================== */
const OGS = (function () {
  'use strict';
  const API = 'https://online-go.com/api/v1/';
  const SEC = 1000, HOUR = 3600e3, DAY = 86400e3, YEAR = 365.25 * DAY;

  /* ---------- small utils ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
  }
  const num = x => { const n = Number(x); return Number.isFinite(n) ? n : null; };
  const intId = x => { const n = parseInt(x, 10); return Number.isFinite(n) && n > 0 ? n : null; };
  function ratingToRank(r) { return Math.log(Math.min(6000, Math.max(100, r)) / 525) * 23.15; }
  /* The inverse: the rating that corresponds to a rank (used for McMahon bars and rank gridlines on rating-based plots).
     Same constants as OGS's own src/lib/rank_utils.ts (A = 525, C = 23.15): rank_to_rating(r) = A * exp(r / C). Exact inverse of ratingToRank
     for ratings in [100, 6000] (ranks about -38.4 .. 56.4); outside that range ratingToRank clamps, so it cannot be inverted. */
  function rankToRating(k) { return 525 * Math.exp(k / 23.15); }
  /* OGS's bounded_rank: the `ranking` field of the OGS API is the rank clamped to [25k, 9d] = [5, 38] (MinRank / MaxRank in rank_utils.ts). ratingToRank is the unclamped
     value (what OGS's own client uses for the rating graph); ratings below ~652 or above ~2709 therefore read 5 / 38 in the API. */
  function boundedRank(k) { return Math.min(38, Math.max(5, k)); }
  /* Rank with a tenth of a rank, exactly as OGS prints it (rankString(r, true)): kyu = ceil((30-r)*10)/10, dan = floor((r-29)*10)/10, e.g. 18.97 -> "11.1k", 30.2 -> "1.2d" */
  function rankTenths(k) {
    if (k == null || !Number.isFinite(k)) return '?';
    return k < 30 ? (Math.ceil((30 - k) * 10) / 10).toFixed(1) + 'k' : (Math.floor((k - 29) * 10) / 10).toFixed(1) + 'd';
  }
  /* OGS rank label (same rules as online-go.com src/lib/rank_utils.ts rankString): whole kyu/dan, '?' if provisional */
  function rankLabel(ranking, opts = {}) {
    if (ranking == null || !Number.isFinite(ranking)) return '?';
    if (opts.provisional) return '?';
    if (opts.pro) return (ranking > 900 ? Math.max(1, Math.floor(ranking - 1036)) : Math.max(1, Math.floor(ranking - 36))) + 'p';
    const r = Math.floor(ranking);
    return r < 30 ? Math.ceil(30 - r) + 'k' : Math.floor(r - 29) + 'd';
  }
  function rankFromRatings(ratings) {
    const o = ratings && ratings.overall;
    if (!o || !Number.isFinite(o.rating)) return { rank: null, provisional: true };
    return { rank: ratingToRank(o.rating), provisional: !(o.deviation < 160) };
  }
  function fmtDur(ms) {
    if (ms == null || !Number.isFinite(ms)) return '—';
    const neg = ms < 0; ms = Math.abs(ms);
    let s;
    if (ms < HOUR) s = Math.max(1, Math.round(ms / 60000)) + 'm';
    else if (ms < 2 * DAY) s = (ms / HOUR).toFixed(ms < 10 * HOUR ? 1 : 0) + 'h';
    else if (ms < 90 * DAY) s = (ms / DAY).toFixed(ms < 10 * DAY ? 1 : 0) + 'd';
    else if (ms < 2 * YEAR) s = (ms / (YEAR / 12)).toFixed(1) + ' mo';
    else s = (ms / YEAR).toFixed(1) + ' y';
    return (neg ? '-' : '') + s;
  }
  function fmtDate(ms, prec = 'day') {
    if (ms == null || !Number.isFinite(ms)) return '—';
    const d = new Date(ms);
    if (prec === 'month') return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short' });
    if (prec === 'time') return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }
  const fmtInt = n => (n == null ? '—' : Number(n).toLocaleString());
  function quantile(sorted, q) {
    if (!sorted.length) return null;
    const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  const median = a => quantile([...a].sort((x, y) => x - y), 0.5);
  function mulberry32(seed) {
    return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }
  function upperBound(sorted, x) { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] <= x) lo = m + 1; else hi = m; } return lo; }
  class Cancelled extends Error { constructor() { super('cancelled'); this.cancelled = true; } }

  /* ---------- round-table result format (verified against OGS source: src/views/Tournament/Tournament.tsx groupify) ----------
     'B+1' = black won, 'W+1' = white won, 'B+0.5,W+0.5' = tie, anything else ('-' etc.) = no result yet */
  function parseResult(res) {
    if (res === 'B+1') return 'B'; if (res === 'W+1') return 'W'; if (res === 'B+0.5,W+0.5') return 'T'; return null;
  }

  /* ---------- request layer: token bucket + limited concurrency + retries + cache ---------- */
  /* Measured from this box (Nov 2026): ~60 requests burst, then HTTP 429 {"detail":"Request was throttled."} above ~2 req/s
     sustained. 429 responses carry Access-Control-Allow-Origin:* so browsers can see them. */
  const L = { capacity: 40, tokens: 40, rate: 1.6, baseRate: 1.6, last: Date.now(), concurrency: 5, active: 0, queue: [], pausedUntil: 0,
    timer: null, done: 0, failed: 0, throttled: 0, seq: 0 };
  const listeners = new Set();
  function notify() { for (const f of listeners) try { f(stats()); } catch (e) {} }
  function stats() { return { queued: L.queue.length, active: L.active, done: L.done, failed: L.failed, throttled: L.throttled, rate: L.rate, pausedUntil: L.pausedUntil, retryIn: Math.max(0, L.pausedUntil - Date.now()) }; }
  function refill() { const t = Date.now(); L.tokens = Math.min(L.capacity, L.tokens + (t - L.last) / 1000 * L.rate); L.last = t; }
  function schedulePump(ms) { if (L.timer) return; L.timer = setTimeout(() => { L.timer = null; pump(); }, Math.max(5, ms)); }
  function pump() {
    while (L.active < L.concurrency && L.queue.length) {
      const now = Date.now();
      if (now < L.pausedUntil) { schedulePump(L.pausedUntil - now); return; }
      refill();
      if (L.tokens < 1) { schedulePump((1 - L.tokens) / L.rate * 1000); return; }
      let bi = 0;
      for (let i = 1; i < L.queue.length; i++) { const a = L.queue[i], b = L.queue[bi]; if (a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq)) bi = i; }
      const item = L.queue.splice(bi, 1)[0];
      L.tokens -= 1; L.active++;
      run(item);
    }
  }
  async function fetchWithTimeout(url, ms) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    try {
      const res = await fetch(url, { signal: ctl.signal });
      const body = res.ok ? await res.json() : null;
      return { status: res.status, ok: res.ok, body };
    } finally { clearTimeout(timer); }
  }
  async function run(item) {
    try {
      if (item.isCancelled()) { item.reject(new Cancelled()); return; }
      let r;
      try { r = await fetchWithTimeout(item.url, item.timeout); }
      catch (e) {
        item.tries++;
        if (item.tries <= 2) { item.seq = ++L.seq; L.queue.push(item); return; }
        L.failed++;
        item.reject(new Error((e && e.name === 'AbortError' ? 'Timed out' : 'Network error') + ' loading ' + item.url));
        return;
      }
      if (r.status === 429) {
        L.throttled++; item.tries++;
        L.rate = Math.max(0.6, L.rate * 0.8); L.tokens = 0;
        L.pausedUntil = Date.now() + Math.min(30000, 3000 * Math.pow(1.6, item.tries));
        notify();
        if (item.tries <= 8) { L.queue.push(item); return; }
        L.failed++; item.reject(new Error('OGS rate limit (HTTP 429) on ' + item.url)); return;
      }
      if (!r.ok) { L.failed++; const e = new Error('HTTP ' + r.status + ' for ' + item.url); e.status = r.status; item.reject(e); return; }
      L.done++; L.rate = Math.min(L.baseRate, L.rate * 1.03);
      item.resolve(r.body);
    } finally { L.active--; notify(); pump(); }
  }
  function isOgsUrl(url) {
    return typeof url === 'string' && (url.startsWith(API) || (CFG.apiBase && url.startsWith(CFG.apiBase)));
  }
  /* Same-origin cache already rate-limits itself against OGS. Do not also drip-feed
     those local requests at 1.6/s — that made a cached visit take as long as a cold one. */
  async function fetchFromCache(url, { timeout = 20000, isCancelled = () => false, tid = null } = {}) {
    let lastErr = null;
    for (let tries = 0; tries < 3; tries++) {
      if (isCancelled()) throw new Cancelled();
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeout);
      try {
        // X-OGS-Tournament: which tournament page this is for, so the cache server applies that tournament's once-a-day refresh rule to game / player requests too
        const res = await fetch(url, tid ? { signal: ctl.signal, headers: { 'X-OGS-Tournament': String(tid) } } : { signal: ctl.signal });
        if (isCancelled()) throw new Cancelled();
        const body = res.ok ? await res.json() : null;
        if (res.status === 429) {
          L.throttled++; notify();
          await new Promise(r => setTimeout(r, Math.min(30000, 3000 * Math.pow(1.6, tries + 1))));
          lastErr = Object.assign(new Error('HTTP 429 for ' + url), { status: 429 });
          continue;
        }
        if (!res.ok) {
          L.failed++; notify();
          const e = new Error('HTTP ' + res.status + ' for ' + url);
          e.status = res.status;
          throw e;
        }
        L.done++; notify();
        return body;
      } catch (e) {
        if (e && e.cancelled) throw e;
        if (e && e.status && e.status !== 429) throw e;
        lastErr = e;
        if (tries >= 2) break;
      } finally { clearTimeout(timer); }
    }
    L.failed++; notify();
    throw lastErr || new Error((lastErr && lastErr.name === 'AbortError' ? 'Timed out' : 'Network error') + ' loading ' + url);
  }
  function enqueue(url, { priority = 5, timeout = 20000, isCancelled = () => false, tid = null } = {}) {
    if (!isOgsUrl(url)) return fetchFromCache(url, { timeout, isCancelled, tid });
    return new Promise((resolve, reject) => {
      L.queue.push({ url, priority, timeout, isCancelled, resolve, reject, tries: 0, seq: ++L.seq });
      notify(); pump();
    });
  }
  function dropQueued(pred) {
    const keep = [];
    for (const it of L.queue) { if (pred(it)) it.reject(new Cancelled()); else keep.push(it); }
    L.queue = keep; notify();
  }

  /* Fetch + cache.
     Requests go to CFG.cacheEndpoint when set (a same-origin prefix or a function(path) → url),
     otherwise directly to the public OGS API. A future shared cache can plug in here, plus
     optional CFG.statusEndpoint / CFG.eventsEndpoint for progress of a server-side crawl.
     Until that backend exists, everything is stored in this browser (IndexedDB, 10 GB cap). */
  /* clock of the cache and the refresh rule; configure({ now }) replaces it (tests) */
  const clk = () => (CFG.now ? CFG.now() : Date.now());
  const CFG = {
    now: null,
    /* Open games and tournament status are refreshed at most once per refreshMs per tournament (the shared server applies the same rule on its side;
       its REFRESH_HOURS wins when there is one). A manual refresh needs minForceMs since the last one. */
    refreshMs: 24 * 3600e3,
    minForceMs: 3600e3,
    apiBase: API,
    cacheEndpoint: null,
    statusEndpoint: null,
    eventsEndpoint: null,
    cacheCap: 10 * 1024 * 1024 * 1024
  };
  function resourceUrl(path) {
    const ep = CFG.cacheEndpoint;
    if (typeof ep === 'function') return ep(path);
    if (ep && typeof ep === 'string') {
      if (ep.includes('?') || ep.endsWith('=')) return ep + encodeURIComponent(path);
      return (ep.endsWith('/') ? ep : ep + '/') + path;
    }
    return CFG.apiBase + path;
  }
  function configure(opts) {
    if (!opts) return { ...CFG };
    if (opts.apiBase != null) CFG.apiBase = opts.apiBase;
    if ('cacheEndpoint' in opts) CFG.cacheEndpoint = opts.cacheEndpoint;
    if ('statusEndpoint' in opts) CFG.statusEndpoint = opts.statusEndpoint;
    if ('eventsEndpoint' in opts) CFG.eventsEndpoint = opts.eventsEndpoint;
    if (opts.cacheCap != null) CFG.cacheCap = opts.cacheCap;
    if ('now' in opts) CFG.now = typeof opts.now === 'function' ? opts.now : null;
    if (opts.refreshMs != null) CFG.refreshMs = opts.refreshMs;
    if (opts.minForceMs != null) CFG.minForceMs = opts.minForceMs;
    return { ...CFG };
  }
  function configureFromPage() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    try {
      if (window.OGS_CACHE_ENDPOINT) configure({ cacheEndpoint: window.OGS_CACHE_ENDPOINT });
      if (window.OGS_STATUS_ENDPOINT) configure({ statusEndpoint: window.OGS_STATUS_ENDPOINT });
      if (window.OGS_EVENTS_ENDPOINT) configure({ eventsEndpoint: window.OGS_EVENTS_ENDPOINT });
      const meta = document.querySelector('meta[name="ogs-cache"]');
      if (meta && meta.content) configure({ cacheEndpoint: meta.content });
    } catch (e) {}
  }
  /* Directory of this page, always with a trailing slash. Needed so
     "api/health" resolves to /ogs-stats/api/health when the address is
     /ogs-stats or /ogs-stats#123 (new URL(..., location.href) would otherwise
     go to /api/health). */
  function pageDirUrl(href) {
    const u = new URL(href || (typeof location !== 'undefined' ? location.href : 'http://localhost/'));
    let path = u.pathname || '/';
    if (/\.[a-z0-9]+$/i.test(path) && !path.endsWith('/')) path = path.replace(/[^/]+$/, '');
    else if (!path.endsWith('/')) path += '/';
    return u.origin + path;
  }
  /* When the page is served by our Node cache, api/health answers and we point
     all requests at the same-origin cache. file:// and a missing server fall
     back to the public OGS API + IndexedDB. Manual endpoints already set via
     configureFromPage / window.OGS_* win and are not overwritten. */
  async function detectServer(opt = {}) {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') return false;
    if (CFG.cacheEndpoint && CFG.statusEndpoint) return true;
    try {
      if (location.protocol === 'file:') return false;
    } catch (e) { return false; }
    const timeout = opt.timeout || 2000;
    const dir = pageDirUrl(location.href);
    const healthUrl = dir + 'api/health';
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => { if (ctl) ctl.abort(); }, timeout);
    try {
      const r = await fetch(healthUrl, { signal: ctl ? ctl.signal : undefined, headers: { Accept: 'application/json' } });
      if (!r.ok) return false;
      const j = await r.json();
      if (!j || !j.ok) return false;
      const base = dir + 'api/';
      const next = {};
      if (!CFG.cacheEndpoint) next.cacheEndpoint = base + 'v1/';
      if (!CFG.statusEndpoint) next.statusEndpoint = base + 'tournaments/';
      if (!CFG.eventsEndpoint) next.eventsEndpoint = base + 'tournaments/';
      if (Object.keys(next).length) configure(next);
      return true;
    } catch (e) {
      return false;
    } finally { clearTimeout(timer); }
  }
  function serverUrls(tid) {
    const st = CFG.statusEndpoint;
    const ev = CFG.eventsEndpoint || st;
    if (!st) return null;
    const base = st.endsWith('/') ? st : st + '/';
    const evBase = ev.endsWith('/') ? ev : ev + '/';
    return { status: base + tid + '/status', events: evBase + tid + '/events', games: base + tid + '/games', refresh: base + tid + '/refresh' };
  }

  const mem = new Map(), inflight = new Map();
  const PREFIX = 'ogsts1:';
  const CACHE_GRACE = 2 * 24 * 3600e3; // expired records are kept two more days (the once-a-day refresh rule serves them past their TTL)
  let persistKind = 'memory'; // 'idb' | 'session' | 'memory'
  let idb = null, idbOpen = null, persistBytes = 0;

  function byteSize(v) {
    try { return new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v)).length; } catch (e) { return 0; }
  }
  function recBytes(rec) { return rec.bytes || byteSize({ d: rec.d, exp: rec.exp }); }
  /* graceMs: entries that expired less than this long ago are kept, so the once-a-day refresh rule can show them (see CACHE_GRACE) */
  function pickEvictions(entries, totalBytes, cap, incomingBytes, keepKey, graceMs = 0) {
    const now = clk();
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
      del.push(e.key); bytes -= e.bytes || 0;
    }
    return del;
  }

  let sessionStore = null;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem('ogsts1:__ok', '1');
      sessionStorage.removeItem('ogsts1:__ok');
      sessionStore = sessionStorage;
    }
  } catch (e) { sessionStore = null; }

  function sessionMeta() {
    const entries = [];
    let total = 0;
    if (!sessionStore) return { entries, total };
    try {
      for (let i = 0; i < sessionStore.length; i++) {
        const k = sessionStore.key(i);
        if (!k || k.indexOf(PREFIX) !== 0 || k === PREFIX + '__ok') continue;
        const raw = sessionStore.getItem(k);
        if (!raw) continue;
        try {
          const o = JSON.parse(raw);
          const rec = { key: k.slice(PREFIX.length), at: o.at || 0, exp: o.exp || 0, bytes: raw.length };
          entries.push(rec); total += rec.bytes;
        } catch (e) {}
      }
    } catch (e) {}
    return { entries, total };
  }
  function sessionGet(key, stale) {
    if (!sessionStore) return undefined;
    try {
      const raw = sessionStore.getItem(PREFIX + key);
      if (!raw) return undefined;
      const o = JSON.parse(raw);
      if (!stale && o.exp && o.exp < clk()) { sessionStore.removeItem(PREFIX + key); return undefined; }
      o.at = clk();
      try { sessionStore.setItem(PREFIX + key, JSON.stringify(o)); } catch (e) {}
      return o;
    } catch (e) { return undefined; }
  }
  function sessionPut(rec) {
    if (!sessionStore) return false;
    const body = JSON.stringify(rec);
    rec.bytes = body.length;
    const { entries, total } = sessionMeta();
    const evict = pickEvictions(entries, total, CFG.cacheCap, rec.bytes, rec.key, CACHE_GRACE);
    evict.forEach(k => { try { sessionStore.removeItem(PREFIX + k); } catch (e) {} mem.delete(k); });
    try { sessionStore.setItem(PREFIX + rec.key, body); return true; }
    catch (e) { return false; }
  }

  function idbReq(req) {
    return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
  }
  function txDone(tx) {
    return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(true); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('aborted')); });
  }
  /* The cache keeps a small in-memory index (key → at/exp/bytes) that is also stored in the 'meta' object store.
     That way a write never has to read the whole cache back (it used to getAll() the entire store on every put,
     which made filling a big tournament slower and slower), and reading a record does not rewrite it. */
  const metaIdx = new Map();
  const metaDirty = new Set();
  let metaTimer = null, putsSinceSweep = 0;
  function flushMeta() {
    metaTimer = null;
    if (!idb || !metaDirty.size) return;
    const keys = [...metaDirty]; metaDirty.clear();
    try {
      const store = idb.transaction('meta', 'readwrite').objectStore('meta');
      for (const k of keys) { const m = metaIdx.get(k); if (m) store.put(m); }
    } catch (e) {}
  }
  function touchMeta(key) {
    const m = metaIdx.get(key); if (!m) return;
    m.at = clk(); metaDirty.add(key);
    if (!metaTimer) metaTimer = setTimeout(flushMeta, 3000);
  }
  function cacheReady() {
    if (idbOpen) return idbOpen;
    if (typeof indexedDB === 'undefined') {
      persistKind = sessionStore ? 'session' : 'memory';
      idbOpen = Promise.resolve(null);
      return idbOpen;
    }
    idbOpen = new Promise(resolve => {
      let settled = false;
      const fallback = () => { if (settled) return; settled = true; persistKind = sessionStore ? 'session' : 'memory'; idb = null; resolve(null); };
      try {
        const req = indexedDB.open('ogsts-cache', 2);
        req.onupgradeneeded = ev => {
          const db = req.result, tx = req.transaction;
          let kvStore;
          if (!db.objectStoreNames.contains('kv')) { kvStore = db.createObjectStore('kv', { keyPath: 'key' }); kvStore.createIndex('at', 'at'); }
          else kvStore = tx.objectStore('kv');
          if (!db.objectStoreNames.contains('meta')) {
            const meta = db.createObjectStore('meta', { keyPath: 'key' });
            if (ev.oldVersion >= 1) { // one-time: build the index from records written by the first version
              const cur = kvStore.openCursor();
              cur.onsuccess = () => { const c = cur.result; if (c) { const r = c.value; meta.put({ key: r.key, at: r.at || 0, exp: r.exp || 0, bytes: r.bytes || 0 }); c.continue(); } };
            }
          }
        };
        req.onblocked = () => { setTimeout(fallback, 1500); }; // an old tab still holds the v1 database
        req.onsuccess = async () => {
          if (settled) { try { req.result.close(); } catch (e) {} return; }
          idb = req.result;
          idb.onversionchange = () => { try { idb.close(); } catch (e) {} idb = null; };
          persistKind = 'idb';
          try {
            const all = await idbReq(idb.transaction('meta', 'readonly').objectStore('meta').getAll());
            metaIdx.clear(); persistBytes = 0;
            for (const m of all || []) { metaIdx.set(m.key, m); persistBytes += m.bytes || 0; }
          } catch (e) { persistBytes = 0; }
          settled = true;
          resolve(idb);
        };
        req.onerror = fallback;
      } catch (e) { fallback(); }
    });
    return idbOpen;
  }
  function idbDrop(keys) { // in-memory bookkeeping for keys that were deleted from the stores
    for (const k of keys) { const m = metaIdx.get(k); if (m) { persistBytes = Math.max(0, persistBytes - (m.bytes || 0)); metaIdx.delete(k); } metaDirty.delete(k); mem.delete(k); }
  }
  async function persistGet(key, stale) {
    await cacheReady();
    if (idb) {
      const meta = metaIdx.get(key);
      if (!meta) return undefined; // known miss, no database read
      try {
        if (!stale && meta.exp && meta.exp < clk()) { await persistDelete([key]); return undefined; }
        const rec = await idbReq(idb.transaction('kv', 'readonly').objectStore('kv').get(key));
        if (!rec) { idbDrop([key]); return undefined; }
        touchMeta(key); rec.at = clk();
        return rec;
      } catch (e) { return undefined; }
    }
    return sessionGet(key, stale);
  }
  async function persistGetMany(keys, stale) {
    await cacheReady();
    const out = new Map();
    if (!keys.length) return out;
    if (idb) {
      try {
        const now = clk();
        const want = keys.filter(k => { const m = metaIdx.get(k); return m && (stale || !(m.exp && m.exp < now)); });
        const store = idb.transaction('kv', 'readonly').objectStore('kv');
        await Promise.all(want.map(async k => {
          try { const rec = await idbReq(store.get(k)); if (rec) { out.set(k, rec); touchMeta(k); } } catch (e) {}
        }));
      } catch (e) {}
      return out;
    }
    if (sessionStore) keys.forEach(k => { const rec = sessionGet(k, stale); if (rec) out.set(k, rec); });
    return out;
  }
  async function persistDelete(keys) {
    if (!keys.length) return;
    await cacheReady();
    if (idb) {
      try {
        const tx = idb.transaction(['kv', 'meta'], 'readwrite');
        const kv = tx.objectStore('kv'), meta = tx.objectStore('meta');
        for (const k of keys) { kv.delete(k); meta.delete(k); }
        await txDone(tx);
      } catch (e) {}
      idbDrop(keys);
      return;
    }
    if (sessionStore) keys.forEach(k => { try { sessionStore.removeItem(PREFIX + k); } catch (e) {} mem.delete(k); });
  }
  async function persistPut(rec) {
    await cacheReady();
    rec.at = rec.at || clk();
    rec.bytes = recBytes(rec);
    if (idb) {
      const write = async () => {
        const meta = { key: rec.key, at: rec.at, exp: rec.exp || 0, bytes: rec.bytes };
        const tx = idb.transaction(['kv', 'meta'], 'readwrite');
        tx.objectStore('kv').put(rec); tx.objectStore('meta').put(meta);
        await txDone(tx);
        const old = metaIdx.get(rec.key);
        if (old) persistBytes -= old.bytes || 0;
        metaIdx.set(rec.key, meta); persistBytes += meta.bytes; metaDirty.delete(rec.key);
      };
      try {
        // Only look at the index when it matters: over the cap, or every so often to sweep expired entries.
        const old = metaIdx.get(rec.key);
        const projected = persistBytes - (old ? old.bytes || 0 : 0) + rec.bytes;
        if (projected > CFG.cacheCap || ++putsSinceSweep >= 500) {
          putsSinceSweep = 0;
          const evict = pickEvictions([...metaIdx.values()], persistBytes, CFG.cacheCap, rec.bytes, rec.key, CACHE_GRACE);
          if (evict.length) await persistDelete(evict);
        }
        await write();
        return true;
      } catch (e) {
        // Quota: evict the oldest half and retry once
        try {
          const entries = [...metaIdx.values()];
          const evict = pickEvictions(entries, persistBytes, Math.min(CFG.cacheCap, persistBytes * 0.5), rec.bytes, rec.key);
          await persistDelete(evict);
          await write();
          return true;
        } catch (e2) { return false; }
      }
    }
    return sessionPut(rec);
  }
  /* stale = true: a record past its TTL is still returned (the refresh rule says this tournament's open data is not due yet) */
  async function cacheGet(key, stale) {
    const m = mem.get(key);
    if (m && (stale || m.exp === 0 || m.exp > clk())) { m.at = clk(); return m.d; }
    const rec = await persistGet(key, stale);
    if (!rec) return undefined;
    mem.set(key, rec);
    return rec.d;
  }
  async function cacheGetMany(keys, stale) {
    const out = [];
    const missing = [];
    for (const key of keys) {
      const m = mem.get(key);
      if (m && (stale || m.exp === 0 || m.exp > clk())) out.push(m.d);
      else missing.push(key);
    }
    if (missing.length) {
      const got = await persistGetMany(missing, stale);
      for (const key of missing) {
        const rec = got.get(key);
        if (rec) { mem.set(key, rec); out.push(rec.d); }
      }
    }
    return out;
  }
  function cacheSet(key, d, ttl) {
    const rec = { key, d, exp: ttl === Infinity ? 0 : clk() + ttl, at: clk() };
    rec.bytes = recBytes(rec);
    mem.set(key, rec);
    return persistPut(rec);
  }
  async function cacheStats() {
    await cacheReady();
    if (idb) return { bytes: persistBytes, count: metaIdx.size, cap: CFG.cacheCap, backend: persistKind };
    if (persistKind === 'session') {
      const { entries, total } = sessionMeta();
      return { bytes: total, count: entries.length, cap: CFG.cacheCap, backend: persistKind };
    }
    let bytes = 0; mem.forEach(r => { bytes += r.bytes || recBytes(r); });
    return { bytes, count: mem.size, cap: CFG.cacheCap, backend: persistKind };
  }
  async function cacheClear() {
    mem.clear();
    await cacheReady();
    if (idb) {
      try {
        const tx = idb.transaction(['kv', 'meta'], 'readwrite');
        tx.objectStore('kv').clear(); tx.objectStore('meta').clear();
        await txDone(tx);
      } catch (e) {}
      metaIdx.clear(); metaDirty.clear(); persistBytes = 0;
    }
    if (sessionStore) {
      const { entries } = sessionMeta();
      entries.forEach(e => { try { sessionStore.removeItem(PREFIX + e.key); } catch (err) {} });
    }
  }
  function api(path, { key = path, priority = 5, ttl = 5 * 60e3, ttlFn = null, slim = x => x, timeout = 20000, isCancelled, tid = null, stale = false } = {}) {
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      const c = await cacheGet(key, stale);
      if (c !== undefined) return c;
      const raw = await enqueue(resourceUrl(path), { priority, timeout, isCancelled, tid });
      const d = slim(raw);
      cacheSet(key, d, ttlFn ? ttlFn(d) : ttl);
      return d;
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  /* ---------- slimmers (keep only what the app uses, so sessionStorage holds more) ---------- */
  function slimTournament(t) {
    const tcp = t.time_control_parameters || {};
    return { id: t.id, name: t.name, description: t.description || '', type: t.tournament_type, director: t.director ? { id: t.director.id, username: t.director.username } : null,
      tcp, rules: t.rules, handicap: t.handicap, board: t.board_size, started: t.started ? Date.parse(t.started) : null,
      ended: t.ended ? Date.parse(t.ended) : null, timeStart: t.time_start ? Date.parse(t.time_start) : null,
      activeRound: t.active_round, settings: t.settings || {}, roundsMeta: t.rounds || [], group: t.group ? { id: t.group.id, name: t.group.name } : null,
      disableVacation: !!t.disable_vacation, ranked: t.ranked, exclusivity: t.exclusivity, minRanking: t.min_ranking, maxRanking: t.max_ranking };
  }
  function slimRounds(rs) {
    return (rs || []).map(r => ({ n: r.round_number, byes: r.byes || [], m: (r.matches || []).map(m => [m.black, m.white, m.result, m.gameid]) }));
  }
  function slimPlayersPage(p) {
    return { count: p.count, next: p.next, results: (p.results || []).map(r => {
      const pl = r.player || {}; const o = pl.ratings && pl.ratings.overall;
      return { id: pl.id, username: pl.username, country: pl.country, ranking: num(pl.ranking), dev: o ? o.deviation : null, pro: !!pl.professional,
        points: num(r.points), sos: num(r.sos), sodos: num(r.sodos), net: num(r.net_points), trank: r.rank || 0,
        dq: !!r.disqualified, resigned: !!r.resigned, eliminated: !!r.eliminated };
    }) };
  }
  /* The whole player list in one request (1.5.0): api/v1/tournaments/<id>/players/all/ redirects to termination-api/tournament/<id>/players,
     a map { "<player id>": { id, username, country, ratings: { overall }, ranking, professional: 0|1, points, net_points, sos, sodos, rank,
     disqualified: 0|1, resigned: 0|1, eliminated: 0|1 } }. Numbers are numbers (the paged list sends "18.00000" strings) and flags are 0/1.
     Same slim shape as slimPlayersPage. Throws on anything that does not look like that map, so the caller falls back to the paged list. */
  function slimPlayersAll(d) {
    const bad = () => Object.assign(new Error('Unexpected shape of the bulk player list'), { badShape: true });
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw bad();
    const vals = Object.values(d);
    if (!vals.length) throw bad(); // an empty map is more likely an error than a tournament without players: let the paged list say so
    const results = vals.map(b => {
      if (!b || typeof b !== 'object' || !(Number(b.id) > 0) || typeof b.username !== 'string') throw bad();
      const o = b.ratings && b.ratings.overall;
      return { id: Number(b.id), username: b.username, country: b.country, ranking: num(b.ranking), dev: o ? num(o.deviation) : null, pro: !!Number(b.professional),
        points: num(b.points), sos: num(b.sos), sodos: num(b.sodos), net: num(b.net_points), trank: Number(b.rank) || 0,
        dq: !!Number(b.disqualified), resigned: !!Number(b.resigned), eliminated: !!Number(b.eliminated) };
    });
    // the map is keyed by player id; give it the paged list's order (points, then tie-breaks) so nothing depends on the source
    results.sort((a, b) => (b.points || 0) - (a.points || 0) || (b.sos || 0) - (a.sos || 0) || (b.sodos || 0) - (a.sodos || 0) || a.id - b.id);
    return { count: results.length, next: null, all: true, results };
  }
  function slimMoves(moves) { return (moves || []).map(m => [m[0], m[1], Math.round(Number(m[2]) || 0)]); }
  function slimClock(c) {
    if (!c) return null;
    const pt = x => x ? { thinking_time: x.thinking_time, periods: x.periods, period_time: x.period_time, moves_left: x.moves_left, block_time: x.block_time } : null;
    return { current_player: c.current_player, last_move: c.last_move, expiration: c.expiration, paused_since: c.paused_since, stone_removal_expiration: c.stone_removal_expiration,
      black_time: pt(c.black_time), white_time: pt(c.white_time), black_player_id: c.black_player_id, white_player_id: c.white_player_id };
  }
  /* A game record comes in one of two shapes, and a record is always wholly one or the other:
       - api/v1/games/<id> (all records cached before 1.5.1, and what browser-only mode fetches): top-level started/ended ISO strings,
         black_lost/white_lost, annulled, historical_ratings, and the live game state under `gamedata`;
       - termination-api/game/<id> (what the cache server fetches from 1.5.1): the live game state itself at the top level
         (game_id, start_time/end_time in seconds, winner, tournament_round, clock, moves, ...). No annulled flag and no ratings.
     Both slim to the same object. A side's rank here is only a fallback: the app shows each player's CURRENT rank from the
     tournament's player list (sideRank below), so it is the same whichever shape the record came in. */
  function isTermGame(g) { return !!g && !g.gamedata && g.game_id != null && !('historical_ratings' in g); }
  function slimGame(g) {
    if (isTermGame(g)) return slimTermGame(g);
    const gd = g.gamedata || {};
    const hr = g.historical_ratings || {};
    const side = c => { const p = (g.players || {})[c] || {}; const h = hr[c] || {}; const rr = rankFromRatings(h.ratings);
      return { id: p.id || (c === 'black' ? g.black : g.white), username: p.username || h.username || '?', country: p.country || h.country, rank: rr.rank, provisional: rr.provisional }; };
    const ended = g.ended ? Date.parse(g.ended) : null;
    return { id: g.id, round: g.tournament_round, started: g.started ? Date.parse(g.started) : (gd.start_time ? gd.start_time * 1000 : null), ended,
      outcome: g.outcome || '', annulled: !!g.annulled, annulledKnown: 'annulled' in g, ranked: g.ranked !== false, blackLost: g.black_lost, whiteLost: g.white_lost,
      black: side('black'), white: side('white'), width: g.width || gd.width, height: g.height || gd.height, handicap: g.handicap || 0, komi: num(g.komi),
      moves: slimMoves(gd.moves), initial: gd.initial_state || null, initialPlayer: gd.initial_player || 'black', phase: gd.phase || (ended ? 'finished' : 'play'),
      clock: ended ? null : slimClock(gd.clock), pause_control: ended ? null : (gd.pause_control || null), paused_since: gd.paused_since || null,
      tc: gd.time_control || null, weekends: !!(g.pause_on_weekends || (gd.time_control && gd.time_control.pause_on_weekends)),
      disableVac: !!gd.disable_vacation, src: 'game' };
  }
  /* termination-api/game/<id>. Same fields as v1's `gamedata` (verified key for key on live games), plus tournament_id/tournament_round.
     Who lost comes from `winner` (a player id): v1's black_lost/white_lost were exactly "winner is the other player" on every cached
     59567 game. A finished game whose winner is neither player (a tie) gets neither flag set, which gameWinner reads as a tie. */
  function slimTermGame(j) {
    const pl = j.players || {};
    const bId = j.black_player_id || (pl.black || {}).id, wId = j.white_player_id || (pl.white || {}).id;
    const side = (c, id) => ({ id, username: (pl[c] || {}).username || '?', country: undefined, rank: num((pl[c] || {}).rank), provisional: false });
    const ended = j.end_time ? j.end_time * 1000 : (j.phase === 'finished' ? (j.clock && Number(j.clock.last_move)) || null : null);
    const winner = num(j.winner);
    const fin = ended != null;
    return { id: j.game_id, round: j.tournament_round, started: j.start_time ? j.start_time * 1000 : null, ended,
      outcome: j.outcome || '', annulled: false, ranked: j.ranked !== false, // no annulled flag here: see annulledMark
      blackLost: fin && winner != null && winner === wId, whiteLost: fin && winner != null && winner === bId,
      black: side('black', bId), white: side('white', wId), width: j.width, height: j.height, handicap: j.handicap || 0, komi: num(j.komi),
      moves: slimMoves(j.moves), initial: j.initial_state || null, initialPlayer: j.initial_player || 'black', phase: j.phase || (fin ? 'finished' : 'play'),
      clock: fin ? null : slimClock(j.clock), pause_control: fin ? null : (j.pause_control || null), paused_since: j.paused_since || null,
      tc: j.time_control || null, weekends: !!(j.pause_on_weekends || (j.time_control && j.time_control.pause_on_weekends)),
      disableVac: !!j.disable_vacation, src: 'game' };
  }
  /* Rank shown for a side of a game: the player's current rank from the tournament's player list (what the standings and the Player
     view show), falling back to the rank stored with the game record only when the player is not in the list (or it has not loaded). */
  function sideRank(M, s) {
    if (!s) return { rank: null, provisional: true };
    const p = M && M.playersById && M.playersById.get(s.id);
    if (p && p.ranking != null) return { rank: p.ranking, provisional: !!(p.provisional || (p.dev != null && p.dev >= 160)), current: true };
    return { rank: s.rank != null ? s.rank : null, provisional: s.provisional !== false, current: false };
  }
  /* ---------- annulled marker (1.5.2) ----------
     Only the upset stats (wins over higher-ranked players, biggest upset, the giant-slayer trophies) leave out annulled games; every
     other view keeps them (see gameWinner). Where the marker comes from, first match wins:
       1. the game record itself, when it is an api/v1 record: those carry OGS's own `annulled` flag (termination-api records do not);
       2. an unranked game cannot be annulled;
       3. the rating-history crawl (server endpoint .../ratings/annulled, from the cached v5 rating histories): a game listed as rated in
          either player's history is not annulled; a finished ranked game missing from a history that covers its end time (fetched
          after it ended) counts as annulled. OGS leaves annulled games out of the rating history (the `annulled` column is always 0),
          but it also leaves out some games it did not annul: in the 2020-21 tournament 59567, 117 of 140 non-annulled correspondence
          timeouts are missing from both players' histories (OGS no longer rates them), so on termination-api records those count as
          annulled here too. On the 2026 tournament 135150 the two agree on all 130 sampled games;
     otherwise there is no marker (null) and the game counts as not annulled, the 1.5.1 behaviour. */
  function setAnnulledMarks(M, d) {
    if (!M || !d) return;
    M.annMarks = { rated: new Set(d.rated || []), annulled: new Set(d.annulled || []), cov: new Map((d.cov || []).map(c => [c[0], [c[1], c[2] || 0]])),
      players: d.players || null, games: d.games || 0, at: d.at || Date.now() };
    M.annVer = (M.annVer || 0) + 1;
  }
  async function pullAnnulledMarks(M) {
    const u = M && ratingUrls(M.tid); if (!u) return false;
    try { const r = await fetch(u.list + '/annulled'); if (!r.ok) return false; setAnnulledMarks(M, await r.json()); return true; } catch (e) { return false; }
  }
  function annulledMark(M, g) {
    if (!g || g.ended == null) return { annulled: null, src: null };
    if (g.annulled === true) return { annulled: true, src: 'game' };
    if (g.annulledKnown) return { annulled: false, src: 'game' };
    if (g.ranked === false || (M && M.t && M.t.ranked === false)) return { annulled: false, src: 'unranked' };
    const A = M && M.annMarks;
    if (A) {
      if (A.annulled.has(g.id)) return { annulled: true, src: 'history' };
      if (A.rated.has(g.id)) return { annulled: false, src: 'history' };
      const e = g.ended / 1000;
      for (const sd of [g.black, g.white]) { const c = sd && A.cov.get(sd.id); if (c && e <= c[0] && e >= c[1]) return { annulled: true, src: 'history' }; }
    }
    return { annulled: null, src: null };
  }
  /* Does a finished game count for the upset stats? Everything except a game known to be annulled. */
  function countsForUpsets(M, g) { return annulledMark(M, g).annulled !== true; }
  /* For the notes under the upset stats: how many of these games were left out as annulled, and how many have no marker. */
  function annulledTally(M, games) {
    let out = 0, unknown = 0, history = 0, game = 0;
    for (const g of games) { const m = annulledMark(M, g); if (m.annulled === true) out++; else if (m.annulled == null) unknown++; if (m.src === 'history') history++; else if (m.src === 'game') game++; }
    return { out, unknown, history, game, total: games.length };
  }
  function slimLiveFromFull(ag) {
    const j = ag.json || {};
    const pl = j.players || {};
    const side = c => ({ id: c === 'black' ? j.black_player_id : j.white_player_id, username: (pl[c] || {}).username || '?', rank: num((pl[c] || {}).rank), provisional: false });
    return { id: ag.id, round: j.tournament_round, tournament: j.tournament_id, started: j.start_time ? j.start_time * 1000 : null, ended: null, outcome: '',
      annulled: false, ranked: j.ranked !== false, black: side('black'), white: side('white'), width: j.width, height: j.height, handicap: j.handicap || 0, komi: num(j.komi),
      moves: slimMoves(j.moves), initial: j.initial_state || null, initialPlayer: j.initial_player || 'black', phase: j.phase || 'play',
      clock: slimClock(j.clock), pause_control: j.pause_control || null, paused_since: j.paused_since || null, tc: j.time_control || null,
      weekends: !!(j.pause_on_weekends || (j.time_control && j.time_control.pause_on_weekends)), disableVac: !!(j.disable_vacation || ag.disable_vacation), src: 'full' };
  }
  function slimFull(f, tid) {
    const u = f.user || {};
    const rr = rankFromRatings(u.ratings);
    return { id: u.id, username: u.username, country: u.country, supporter: !!u.supporter, vacationLeft: num(u.vacation_left), onVacation: !!u.on_vacation,
      ranking: num(u.ranking), provisional: rr.provisional, fetchedAt: Date.now(),
      games: (f.active_games || []).filter(g => g.json && Number(g.json.tournament_id) === Number(tid)).map(slimLiveFromFull) };
  }

  /* ---------- API wrappers ---------- */
  const getTournament = (id, o) => api(`tournaments/${id}`, { tid: id, ...o, key: 't:' + id, slim: slimTournament, ttl: 5 * 60e3 });
  const getRounds = (id, o) => api(`tournaments/${id}/rounds`, { tid: id, ...o, key: 'r:' + id, slim: slimRounds, ttl: 5 * 60e3, timeout: 45000 });
  const getPlayersPage = (id, page, o) => api(`tournaments/${id}/players?page_size=100&page=${page}`, { tid: id, ...o, key: `p:${id}:${page}`, slim: slimPlayersPage, ttl: 10 * 60e3 });
  const getPlayersAll = (id, o) => api(`tournaments/${id}/players/all`, { tid: id, ...o, key: `p:${id}:0`, slim: slimPlayersAll, ttl: 10 * 60e3, timeout: 60000 });
  /* The tournament's whole player list. With the cache server: one bulk request (players/all), cached under p:<tid>:0. The bulk
     endpoint answers from OGS's termination API, which sends no CORS header, so browser-only mode (and any failure, timeout or
     unexpected shape of the bulk call) uses the paged list as before: p:<tid>:<page>, 100 per page. Paged records cached by older
     versions keep working: inside the daily window the server answers the bulk request with 409 "use the pages" when it holds the
     pages but no bulk record yet, so no OGS request is made just because the version changed. onPage(n) is called per page read. */
  async function getPlayers(id, o = {}, onPages) {
    if (CFG.cacheEndpoint && !o.pagedOnly) {
      try {
        const all = await getPlayersAll(id, o);
        if (onPages) onPages(1, 1);
        return { list: all.results, source: 'bulk' };
      } catch (e) {
        if (e && e.cancelled) throw e;
      }
    }
    const first = await getPlayersPage(id, 1, o);
    const pages = Math.ceil((first.count || 0) / 100);
    if (onPages) onPages(1, Math.max(1, pages));
    const rest = [];
    for (let p = 2; p <= pages; p++) rest.push(getPlayersPage(id, p, o).then(x => { if (onPages) onPages(1, 0); return x; }));
    const all = [first, ...(await Promise.all(rest))];
    // pages are read at different moments and OGS's order is not stable between equal scores: keep each player once
    const seen = new Set(), list = [];
    for (const pg of all) for (const r of pg.results) if (!seen.has(r.id)) { seen.add(r.id); list.push(r); }
    return { list, source: 'pages' };
  }
  const getGame = (gid, o) => api(`games/${gid}`, { ...o, key: 'g:' + gid, slim: slimGame, ttlFn: d => (d.ended ? Infinity : 10 * 60e3) });
  const getFull = (pid, tid, o) => api(`players/${pid}/full`, { tid, ...o, key: `f:${pid}:${tid}`, slim: f => slimFull(f, tid), ttl: 10 * 60e3 });

  /* ---------- clock + vacation helpers ---------- */
  function isWeekendUTC(ms) { const d = new Date(ms).getUTCDay(); return d === 6 || d === 0; }
  /* active (clock-running) ms between a and b when weekends (Sat+Sun UTC) are paused */
  function activeBetween(a, b, weekends) {
    if (!(b > a)) return 0;
    if (!weekends) return b - a;
    let t = a, act = 0;
    while (t < b) {
      const next = Math.min(b, Math.floor(t / DAY) * DAY + DAY);
      if (!isWeekendUTC(t)) act += next - t;
      t = next;
    }
    return act;
  }
  /* OGS gives the players 24 hours to agree on the dead stones in a scoring (stone removal) phase: clock.stone_removal_expiration - paused_since
     is exactly 86,401 s in the live 135150 games, and the forum/OGS issue tracker describe the same 24 h timer for correspondence games.
     Used only when the game record carries no stone_removal_expiration (e.g. data cached by an older version). */
  const STONE_REMOVAL_MS = 24 * 3600e3;
  /* wall-clock time needed to consume `active` ms starting at `start` with weekend pauses */
  function wallForActive(start, active, weekends) {
    if (!weekends || active <= 0) return Math.max(0, active);
    let t = start, left = active, guard = 0;
    while (left > 0 && guard++ < 200000) {
      const next = Math.floor(t / DAY) * DAY + DAY;
      if (!isWeekendUTC(t)) { const take = Math.min(left, next - t); left -= take; t += take; } else t = next;
    }
    return t - start;
  }
  function clockTotalSec(pt, tc) {
    if (!pt) return null;
    if (typeof pt === 'number') return pt;
    let s = Number(pt.thinking_time) || 0;
    if (pt.periods && pt.period_time) s += pt.periods * pt.period_time;
    if (pt.block_time) s += Number(pt.block_time) || 0;
    if (!s && tc && tc.per_move) s = tc.per_move;
    return s;
  }
  /* Vacation policy (forums.online-go.com/t/query-about-my-vacation-time/2024, confirmed by anoek Aug 29 2026):
     non-supporters max 30 days, regain 1 day per 8 days off vacation; supporters max 60 days, 1 day per 5 days. */
  function vacPolicy(supporter) { return supporter ? { cap: 60 * DAY, rate: 1 / 5 } : { cap: 30 * DAY, rate: 1 / 8 }; }

  /* Analyse one unfinished game's clock right now */
  function gameClockState(g, players, t, now) {
    const c = g.clock || {};
    const cpId = c.current_player;
    const cpColor = cpId === g.black.id ? 'black' : cpId === g.white.id ? 'white' : null;
    const oppId = cpColor === 'black' ? g.white.id : g.black.id;
    const pc = g.pause_control || {};
    const vacKeys = Object.keys(pc).filter(k => /^vacation-\d+$/.test(k)).map(k => Number(k.slice(9)));
    const weekendPaused = !!pc.weekend;
    const playerPaused = !!pc.paused;
    const stoneRemoval = !!pc['stone-removal'] || g.phase === 'stone removal';
    const lastMove = Number(c.last_move) || (g.started || now);
    const tcSystem = (g.tc && (g.tc.system || g.tc.time_control)) || (t.tcp && t.tcp.system) || 'unknown';
    const noClock = tcSystem === 'none';
    const vacAllowed = !(t.disableVacation || g.disableVac);
    // clock stops while any player in the game is on vacation; use paused_since if the pause began after the last move
    let stopAt = now;
    const pausedSince = Number(c.paused_since || g.paused_since) || null;
    // While the clock is paused (vacation, manual pause, stone removal) it does not run. A pause that began BEFORE the last move
    // (e.g. the opponent moved while this player was on vacation) means no time has been used since that move.
    if ((vacKeys.length || playerPaused || stoneRemoval) && pausedSince) stopAt = Math.min(now, Math.max(lastMove, pausedSince));
    const activeElapsed = activeBetween(lastMove, stopAt, g.weekends);
    const total = clockTotalSec(cpColor ? c[cpColor + '_time'] : null, g.tc);
    const clockLeft = (total == null || noClock) ? null : Math.max(0, total * SEC - activeElapsed);
    const cp = players.get(cpId), opp = players.get(oppId);
    // "stall date": if the player to move never moves again, when does the game end by timeout?
    let stall = null, stallParts = null;
    if (clockLeft != null && cpColor) {
      let frozen = 0;
      const cpVac = cp && cp.vacationLeft != null ? cp.vacationLeft * SEC : null;
      const pol = vacPolicy(cp && cp.supporter);
      if (vacAllowed && opp && opp.onVacation && opp.vacationLeft != null) frozen = Math.max(frozen, opp.vacationLeft * SEC);
      let vacUse = 0;
      if (vacAllowed && cpVac != null) {
        const clockWall = wallForActive(now + frozen, clockLeft, g.weekends);
        if (cp.onVacation) { frozen = Math.max(frozen, cpVac); vacUse = Math.min(pol.cap, clockLeft * pol.rate); }
        else vacUse = Math.min(pol.cap, cpVac + clockWall * pol.rate);
        const clockWall2 = wallForActive(now + frozen, clockLeft, g.weekends);
        stall = now + frozen + clockWall2 + vacUse;
        stallParts = { frozen, clockWall: clockWall2, vacUse, knownVac: true };
      } else {
        const clockWall = wallForActive(now + frozen, clockLeft, g.weekends);
        stall = now + frozen + clockWall;
        stallParts = { frozen, clockWall, vacUse: 0, knownVac: !vacAllowed };
      }
    }
    // Scoring (stone removal) phase: the players' clocks are paused; the only timer is OGS's stone-removal timer
    // (clock.stone_removal_expiration, 24 h from the start of the phase or the last change of the marks). When it runs out the
    // game is scored as it stands, so that is when the game ends if nobody does anything.
    let srSince = null, srExpire = null, srKnown = false;
    if (stoneRemoval) {
      srSince = pausedSince || lastMove;
      const e = Number(c.stone_removal_expiration);
      srKnown = e > 0;
      srExpire = srKnown ? e : srSince + STONE_REMOVAL_MS;
      stall = srExpire;
      stallParts = { frozen: 0, clockWall: 0, vacUse: 0, knownVac: true, stoneRemoval: true, srKnown };
    }
    return { cpId, cpColor, oppId, idle: Math.max(0, now - lastMove), lastMove, clockLeft, stall, stallParts, vacKeys, weekendPaused,
      playerPaused, stoneRemoval, srSince, srExpire, srKnown, noClock, vacAllowed, tcSystem,
      // the clock has run out and nothing pauses it: OGS ends the game by timeout as soon as its server notices
      expired: !stoneRemoval && stall != null && stall <= now };
  }

  /* split a game's move times by color */
  function moveTimesByColor(g) {
    const out = { black: [], white: [] };
    const hcFree = g.handicap > 1 && (!g.initial || !g.initial.black);
    let color = g.initialPlayer === 'white' ? 'white' : 'black';
    g.moves.forEach((m, i) => {
      const t = m[2];
      if (t > 0) out[color].push(t);
      if (!(hcFree && i < g.handicap - 1)) color = color === 'black' ? 'white' : 'black';
    });
    return out;
  }

  /* ---------- prediction: Monte Carlo over unfinished games ---------- */
  /* Backtest (scratch/bt2.cjs): 56 checkpoints (10%..90% through rounds 6-9) of finished tournaments 70619 and 59247,
     analog model with kFrac 0.3, paceScale 0.5: the real round end fell inside the simulated 5-95% band 74% of the time
     (inside 10-90%: 62%); misses were mostly EARLIER than the band; median error: prediction ~20% of the remaining time too late. */
  const BACKTEST = { checkpoints: 56, rounds: 8, tournaments: [70619, 59247], in5to95: 0.74, in10to90: 0.62, lateBiasOfRemaining: 0.2 };
  const ASSUME = {
    ownWeight: 0.6,     // weight on the game's own per-player pace (scaled down when <20 own moves)
    ownFull: 20,
    sims: 1000,
    overrunFrac: 0.10,  // if a game is already longer than every sampled finished game: up to 10% more moves
    overrunMin: 6,
    model: 'analog',
    kMin: 10,
    kFrac: 0.3,
    paceScale: 0.5,
  };
  /* ---------- scoring (stone removal) phase model ----------
     Evidence (tournament 135150, 28 finished games that ended by score; scratch/pred/scoredur.py): the phase after the two passes took
     median 0.65 h, 75% under 3.6 h, longest 15.6 h, none longer than the 24 h stone-removal timer. So for an open game already
     `elapsed` into the phase we draw from the finished games that were still in the phase after that long (their remaining time),
     and never later than the timer that is running (clock.stone_removal_expiration). With no such sample we fall back to the timer
     itself, which is the latest it can end unless a player changes the marks (that restarts the timer; we do not model it). */
  function scoringPlan(series, cs, now) {
    const el = Math.max(0, now - cs.srSince), rem = Math.max(0, cs.srExpire - now);
    const rs = []; let nAll = 0;
    for (const q of series || []) if (q.sd != null) { nAll++; if (q.sd > el) rs.push(q.sd - el); }
    return { rem, rs, nAll, elapsed: el };
  }
  function scoringDraw(plan, rnd) { // -> ms from now; sets plan.capped when the timer decided it
    if (plan.rs.length) { const v = plan.rs[Math.floor(rnd() * plan.rs.length)]; if (v < plan.rem) return v; }
    plan.capped = (plan.capped || 0) + 1; return plan.rem;
  }
  function predict(ctx) {
    const { holdouts, pool, now, seed = 12345, sims = ASSUME.sims } = ctx;
    const rnd = mulberry32(seed);
    const poolTimes = Float64Array.from(pool.moveTimes).sort();
    const totals = Int32Array.from(pool.totals).sort();
    const G = holdouts.length;
    if (!G) return null;
    const prepared = holdouts.map(h => {
      const byColor = moveTimesByColor(h.game);
      const cur = h.cs.cpColor || 'black', other = cur === 'black' ? 'white' : 'black';
      const ownCur = Float64Array.from(byColor[cur]).sort(), ownOth = Float64Array.from(byColor[other]).sort();
      const m = h.game.moves.length;
      const tStart = upperBound(totals, m);
      return { h, ownCur, ownOth, m, tStart, wCur: ASSUME.ownWeight * Math.min(1, ownCur.length / ASSUME.ownFull), wOth: ASSUME.ownWeight * Math.min(1, ownOth.length / ASSUME.ownFull),
        stallRel: h.cs.stall != null ? h.cs.stall - now : Infinity, idle: h.cs.idle, ends: new Float64Array(sims), lastCount: 0, stallCount: 0, overrun: tStart >= totals.length,
        sr: h.cs.stoneRemoval ? scoringPlan(pool.series, h.cs, now) : null };
    });
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    function drawMove(own, w) {
      if (own.length && rnd() < w) return pick(own);
      return poolTimes.length ? pick(poolTimes) : (own.length ? pick(own) : DAY);
    }
    const roundEnds = new Float64Array(sims);
    for (let s = 0; s < sims; s++) {
      let mx = -Infinity, mxi = -1;
      for (let gi = 0; gi < G; gi++) {
        const p = prepared[gi];
        let end;
        if (p.sr) { end = now + scoringDraw(p.sr, rnd); if (p.sr.capped) { p.stallCount = p.sr.capped; } }
        else {
          // 1) the move currently pending, conditional on it lasting longer than the idle time so far
          const iOwn = upperBound(p.ownCur, p.idle), iPool = upperBound(poolTimes, p.idle);
          const kOwn = p.ownCur.length - iOwn, kPool = poolTimes.length - iPool;
          const mOwn = p.ownCur.length ? p.wCur * kOwn / p.ownCur.length : 0;
          const mPool = poolTimes.length ? (1 - (p.ownCur.length ? p.wCur : 0)) * kPool / poolTimes.length : 0;
          let wait, stalled = false;
          if (mOwn + mPool <= 0) { stalled = true; }
          else {
            const v = (rnd() * (mOwn + mPool) < mOwn) ? p.ownCur[iOwn + Math.floor(rnd() * kOwn)] : poolTimes[iPool + Math.floor(rnd() * kPool)];
            wait = v - p.idle;
            if (wait >= p.stallRel) stalled = true;
          }
          if (stalled) { end = now + p.stallRel; if (!Number.isFinite(end)) end = now + p.idle * 2 + 30 * DAY; p.stallCount++; }
          else {
            // 2) remaining moves after this one, from finished games in this tournament that were longer than this game is now
            let R;
            if (!p.overrun) R = totals[p.tStart + Math.floor(rnd() * (totals.length - p.tStart))] - p.m - 1;
            else R = Math.floor(rnd() * Math.max(ASSUME.overrunMin, ASSUME.overrunFrac * p.m));
            let sum = wait;
            for (let k = 0; k < R; k++) sum += (k % 2 === 0) ? drawMove(p.ownOth, p.wOth) : drawMove(p.ownCur, p.wCur);
            end = now + sum;
          }
        }
        p.ends[s] = end;
        if (end > mx) { mx = end; mxi = gi; }
      }
      roundEnds[s] = mx;
      if (mxi >= 0) prepared[mxi].lastCount++;
    }
    const sorted = Float64Array.from(roundEnds).sort();
    const games = prepared.map(p => {
      const e = Float64Array.from(p.ends).sort();
      return { id: p.h.game.id, p10: quantile(e, 0.1), p50: quantile(e, 0.5), p90: quantile(e, 0.9), pLast: p.lastCount / sims, pStall: p.stallCount / sims, overrun: p.overrun, h: p.h };
    }).sort((a, b) => b.pLast - a.pLast || b.p50 - a.p50);
    return { sims, roundEnds: sorted, p10: quantile(sorted, 0.1), p25: quantile(sorted, 0.25), p50: quantile(sorted, 0.5), p75: quantile(sorted, 0.75), p90: quantile(sorted, 0.9), games,
      poolMoves: poolTimes.length, poolGames: totals.length, poolMedianMove: quantile(poolTimes, 0.5), poolMedianTotal: quantile(totals, 0.5) };
  }


  /* ---------- prediction model B ("analog games"): for each open game, find finished games of this tournament that
     reached the same move number, were still running after the same idle time, and had the most similar pace so far.
     Their actual remaining time (which already contains their vacations, weekend pauses, resignations and timeouts)
     is the sample for how much longer this game will take. ---------- */
  function predictAnalog(ctx) {
    const { holdouts, pool, now, seed = 12345, sims = ASSUME.sims } = ctx;
    const rnd = mulberry32(seed);
    const series = pool.series || [];
    const G = holdouts.length;
    if (!G) return null;
    const prepared = holdouts.map(h => {
      // h.nMoves / h.elapsed are precomputed when the prediction runs in the worker (which has no game objects)
      const g = h.game, m = h.nMoves != null ? h.nMoves : g.moves.length;
      const elapsedToLast = h.elapsed != null ? h.elapsed : g.moves.reduce((s, x) => s + (x[2] > 0 ? x[2] : 0), 0);
      const paceG = m > 0 ? Math.max(1, elapsedToLast) / m : null;
      const idle = h.cs.idle;
      const elig = [];
      for (const q of series) {
        if (q.T < m) continue;
        const left = q.dur - q.cum[m];
        if (!(left > idle)) continue;
        const paceQ = m > 0 ? Math.max(1, q.cum[m]) / m : null;
        elig.push({ left: left - idle, dist: (paceG && paceQ) ? Math.abs(Math.log(paceQ / paceG)) : 0, ratio: (paceG && paceQ) ? paceG / paceQ : 1 });
      }
      elig.sort((a, b) => a.dist - b.dist);
      const k = Math.min(elig.length, Math.max(ASSUME.kMin, Math.ceil(ASSUME.kFrac * elig.length)));
      const nb = elig.slice(0, k);
      const stallRel = h.cs.stall != null ? h.cs.stall - now : null;
      const sr = h.cs.stoneRemoval ? scoringPlan(series, h.cs, now) : null;
      return { h, m, nb, stallRel, idle, sr, ends: new Float64Array(sims), lastCount: 0, stallCount: 0, overrun: sr ? false : nb.length === 0 };
    });
    const roundEnds = new Float64Array(sims);
    for (let s = 0; s < sims; s++) {
      let mx = -Infinity, mxi = -1;
      for (let gi = 0; gi < G; gi++) {
        const p = prepared[gi];
        let end;
        if (p.sr) { end = now + scoringDraw(p.sr, rnd); p.stallCount = p.sr.capped || 0; }
        else if (p.h.cs.expired) { end = now; }
        else if (p.nb.length) {
          const q = p.nb[Math.floor(rnd() * p.nb.length)];
          end = now + q.left * Math.pow(q.ratio, ASSUME.paceScale);
        } else if (p.stallRel != null) { end = now + p.stallRel; p.stallCount++; }
        else { end = now + p.idle * (0.5 + rnd()); p.stallCount++; }
        p.ends[s] = end;
        if (end > mx) { mx = end; mxi = gi; }
      }
      roundEnds[s] = mx;
      if (mxi >= 0) prepared[mxi].lastCount++;
    }
    const sorted = Float64Array.from(roundEnds).sort();
    const games = prepared.map(p => {
      const e = Float64Array.from(p.ends).sort();
      return { id: p.h.game ? p.h.game.id : p.h.id, p10: quantile(e, 0.1), p50: quantile(e, 0.5), p90: quantile(e, 0.9), pLast: p.lastCount / sims, pStall: p.stallCount / sims, overrun: p.overrun, analogs: p.sr ? p.sr.rs.length : p.nb.length, scoring: p.sr ? { elapsed: p.sr.elapsed, remaining: p.sr.rem, samples: p.sr.rs.length, of: p.sr.nAll } : null, h: p.h };
    }).sort((a, b) => b.pLast - a.pLast || b.p50 - a.p50);
    const pt = Float64Array.from(pool.moveTimes || []).sort(), tt = Int32Array.from(pool.totals || []).sort();
    return { model: 'analog', sims, roundEnds: sorted, p05: quantile(sorted, 0.05), p95: quantile(sorted, 0.95), p10: quantile(sorted, 0.1), p25: quantile(sorted, 0.25), p50: quantile(sorted, 0.5), p75: quantile(sorted, 0.75), p90: quantile(sorted, 0.9), games,
      poolMoves: pt.length, poolGames: series.length, poolMedianMove: quantile(pt, 0.5), poolMedianTotal: quantile(tt, 0.5) };
  }

  function predictTournamentEnd(ctx) {
    const { roundEnds, remainingRounds, pastDurations, currentRoundStart, seed = 999 } = ctx;
    if (remainingRounds == null || !roundEnds || !roundEnds.length) return null;
    const rnd = mulberry32(seed);
    const pool = pastDurations.length ? pastDurations : Array.from(roundEnds, e => e - currentRoundStart);
    const out = new Float64Array(roundEnds.length);
    for (let i = 0; i < roundEnds.length; i++) {
      let t = roundEnds[i];
      for (let r = 0; r < remainingRounds; r++) t += pool[Math.floor(rnd() * pool.length)];
      out[i] = t;
    }
    out.sort();
    return { p05: quantile(out, 0.05), p10: quantile(out, 0.1), p50: quantile(out, 0.5), p90: quantile(out, 0.9), p95: quantile(out, 0.95), usedPast: pastDurations.length > 0, nExamples: pool.length, remainingRounds };
  }

  /* ---------- whole-tournament analysis ---------- */
  function pickSample(matches, n, seed) {
    if (matches.length <= n) return matches.slice();
    const rnd = mulberry32(seed); const a = matches.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a.slice(0, n);
  }

  function attachGame(M, g) {
    if (!M || !g) return;
    const prev = M.games.get(g.id);
    if (!prev || (g.src === 'game' && prev.src !== 'game' && g.ended) || (!prev.ended && g.src === 'full')) M.games.set(g.id, g);
  }
  function gameInventory(M) {
    let total = 0, have = 0;
    if (M && M.rounds) M.rounds.forEach(r => r.m.forEach(m => {
      total++;
      const g = M.games.get(m[3]);
      if (g && g.src === 'game') have++;
    }));
    return { have, total };
  }
  function refreshPrediction(M, now) {
    now = now || Date.now();
    M.now = now;
    const fin = [...M.games.values()].filter(g => g.ended && g.moves);
    M.pool = buildPool(fin);
    if (M.holdouts && M.holdouts.length) {
      for (const h of M.holdouts) h.cs = gameClockState(h.game, M.fulls, M.t, now);
      M.prediction = (ASSUME.model === 'analog' ? predictAnalog : predict)({ holdouts: M.holdouts, pool: M.pool, now, seed: M.tid });
      finishPrediction(M, now);
    }
    return M;
  }
  function finishPrediction(M, now) {
    const cur = M.roundInfo.find(r => r.n === M.currentRound);
    const past = M.roundInfo.filter(r => r.duration != null).map(r => r.duration);
    if (cur && cur.start && M.prediction) past.push(M.prediction.p50 - cur.start);
    const numRounds = M.t.type === 'roundrobin' ? 1 : num(M.t.settings.num_rounds);
    M.tournamentEnd = predictTournamentEnd({
      roundEnds: M.prediction.roundEnds,
      remainingRounds: numRounds != null && M.currentRound != null ? Math.max(0, numRounds - M.currentRound) : null,
      pastDurations: past, currentRoundStart: cur ? cur.start : now
    });
  }

  /* ---------- off-thread prediction ----------
     The analog prediction (sorting millions of move times, 1000 simulations per open game) is pure number crunching
     on data that only grows, so it runs in a Web Worker built from a Blob (works from the single-file build and from
     file://). The worker keeps each finished game's cumulative-time series (sent once, transferred, never again); each
     request sends only the ids in M.games order (the order matters: it decides tie-breaks and the seeded picks, so the
     answer is identical to the synchronous path), plus a small stub per open game. Where Workers are missing, blocked
     (CSP) or broken, the same code runs on the main thread. Requests are coalesced (at most one running and one
     waiting) and the callers throttle by new games and by elapsed time. */
  const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  function predictWorkerMain() { // runs INSIDE the worker: predictAnalog, quantile, mulberry32 and ASSUME are prepended to it
    const store = new Map();
    onmessage = e => {
      const m = e.data;
      try {
        if (m.op === 'reset') store.clear();
        else if (m.op === 'add') for (const it of m.items) store.set(it.id, it);
        else if (m.op === 'predict') {
          Object.assign(ASSUME, m.assume);
          const series = [], mts = [], totals = [];
          let nmt = 0;
          for (const id of m.order) {
            const it = store.get(id); if (!it) continue;
            totals.push(it.T); if (it.mt.length) { mts.push(it.mt); nmt += it.mt.length; }
            if (it.cum) series.push(it);
          }
          const moveTimes = new Float64Array(nmt);
          let o = 0; for (const a of mts) { moveTimes.set(a, o); o += a.length; }
          const t0 = Date.now();
          const r = predictAnalog({ holdouts: m.holdouts.map((h, i) => Object.assign({ hi: i }, h)), pool: { series, moveTimes, totals }, now: m.now, seed: m.seed });
          for (const g of r.games) { g.hi = g.h.hi; delete g.h; }
          postMessage({ rid: m.rid, result: r, ms: Date.now() - t0 }, [r.roundEnds.buffer]);
        }
      } catch (err) { postMessage({ rid: m.rid, error: String(err && err.message || err) }); }
    };
  }
  const PRED = { worker: null, failed: false, sent: new Map(), lastM: null, waiters: new Map(), rid: 0, want: null, running: null,
    lastCost: 0, lastEndAt: -1e9, stats: { runs: 0, worker: 0, sync: 0, maxMainMs: 0, totalMainMs: 0, totalWorkerMs: 0 } };
  function predWorkerSource() {
    return ['var ASSUME = {};', quantile, mulberry32, scoringPlan, scoringDraw, predictAnalog].map(f => typeof f === 'string' ? f : f.toString()).join('\n') + '\n(' + predictWorkerMain.toString() + ')();';
  }
  function predWorker() {
    if (PRED.worker) return PRED.worker;
    if (PRED.failed || typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return null;
    try {
      const url = URL.createObjectURL(new Blob([predWorkerSource()], { type: 'text/javascript' }));
      const w = new Worker(url);
      URL.revokeObjectURL(url);
      w.onmessage = e => {
        const m = e.data, wt = PRED.waiters.get(m.rid);
        if (!wt) return;
        PRED.waiters.delete(m.rid);
        if (m.error) wt.reject(new Error(m.error)); else wt.resolve(m);
      };
      w.onerror = e => {
        PRED.failed = true; PRED.worker = null;
        try { w.terminate(); } catch (x) {}
        for (const wt of PRED.waiters.values()) wt.reject(new Error('worker failed'));
        PRED.waiters.clear();
      };
      PRED.worker = w;
    } catch (e) { PRED.failed = true; PRED.worker = null; }
    return PRED.worker;
  }
  function predItem(g) {
    const mv = g.moves, T = mv.length;
    let n = 0; for (let i = 0; i < T; i++) if (mv[i][2] > 0) n++;
    const mt = new Float64Array(n);
    let k = 0; for (let i = 0; i < T; i++) if (mv[i][2] > 0) mt[k++] = mv[i][2];
    const it = { id: g.id, T, mt, cum: null, dur: 0 };
    if (g.started && g.ended > g.started) { const s = seriesOf(g); it.cum = s.cum; it.dur = s.dur; it.sd = s.sd; }
    return it;
  }
  const tick = () => new Promise(r => setTimeout(r, 0));
  async function predictOnWorker(M, now, w) {
    if (PRED.lastM !== M) { w.postMessage({ op: 'reset' }); PRED.sent.clear(); PRED.lastM = M; }
    const fin = [];
    for (const g of M.games.values()) if (g.ended && g.moves) fin.push(g);
    let items = [], bufs = [], t0 = nowMs(), main = 0;
    const flush = () => { if (items.length) { w.postMessage({ op: 'add', items }, bufs); items = []; bufs = []; } };
    for (const g of fin) {
      if (PRED.sent.get(g.id) === g) continue;
      const it = predItem(g); PRED.sent.set(g.id, g);
      items.push(it); bufs.push(it.mt.buffer); if (it.cum) bufs.push(it.cum.buffer);
      if (items.length >= 400) flush();
      if (nowMs() - t0 > 25) { flush(); main += nowMs() - t0; await tick(); t0 = nowMs(); }
    }
    flush();
    const hs = M.holdouts;
    for (const h of hs) h.cs = gameClockState(h.game, M.fulls, M.t, now);
    const stubs = hs.map(h => ({ id: h.game.id, nMoves: h.game.moves.length, elapsed: h.game.moves.reduce((s, x) => s + (x[2] > 0 ? x[2] : 0), 0), cs: { idle: h.cs.idle, stall: h.cs.stall, stoneRemoval: h.cs.stoneRemoval, srSince: h.cs.srSince, srExpire: h.cs.srExpire, expired: h.cs.expired } }));
    const rid = ++PRED.rid;
    const reply = new Promise((resolve, reject) => PRED.waiters.set(rid, { resolve, reject }));
    w.postMessage({ op: 'predict', rid, order: fin.map(g => g.id), holdouts: stubs, now, seed: M.tid,
      assume: { sims: ASSUME.sims, kMin: ASSUME.kMin, kFrac: ASSUME.kFrac, paceScale: ASSUME.paceScale } });
    main += nowMs() - t0;
    const m = await reply;
    t0 = nowMs();
    const r = m.result;
    for (const g of r.games) { g.h = hs[g.hi]; delete g.hi; }
    M.now = now;
    M.pool = { games: fin.length, series: [], moveTimes: [], totals: [], inWorker: true };
    M.prediction = r;
    finishPrediction(M, now);
    main += nowMs() - t0;
    PRED.stats.worker++; PRED.stats.totalWorkerMs += m.ms || 0;
    return main;
  }
  async function predictRun(M, now) {
    const t0 = nowMs();
    let main = null;
    const w = ASSUME.model === 'analog' && M.holdouts && M.holdouts.length ? predWorker() : null;
    if (w) {
      try { main = await predictOnWorker(M, now, w); } catch (e) { main = null; if (e && /worker failed/.test(e.message)) PRED.failed = true; }
    }
    if (main == null) { refreshPrediction(M, now); main = nowMs() - t0; PRED.stats.sync++; }
    PRED.stats.runs++; PRED.stats.totalMainMs += main; PRED.stats.maxMainMs = Math.max(PRED.stats.maxMainMs, main);
    PRED.lastCost = nowMs() - t0; PRED.lastEndAt = nowMs();
  }
  /* Recompute M.prediction and M.tournamentEnd. Resolves when the newest request has been applied. */
  function refreshPredictionAsync(M, now) {
    PRED.want = { M, now: now || Date.now() };
    if (!PRED.running) {
      PRED.running = (async () => {
        try { while (PRED.want) { const q = PRED.want; PRED.want = null; try { await predictRun(q.M, q.now); } catch (e) {} } }
        finally { PRED.running = null; }
      })();
    }
    return PRED.running.then(() => M);
  }
  /* Called as games arrive: starts a refresh when 80 or more new games have come in AND enough time has passed
     (8 s, or 6x the last refresh's wall time, whichever is longer). force = always refresh (end of a load). */
  function predictionGate(M, now, onDone) {
    let lastHave = 0;
    return function (have, force) {
      if (!force) {
        if (have - lastHave < 80) return null;
        if (nowMs() - PRED.lastEndAt < Math.max(8000, 6 * PRED.lastCost)) return null;
      }
      lastHave = have;
      return refreshPredictionAsync(M, now()).then(() => { if (onDone) try { onDone(M); } catch (e) {} });
    };
  }
  /* Background crawl of every game in a tournament the user asked for. Not started on a timer.
     When a same-origin cache is present, startServerSync joins (or starts) the shared server
     crawl, which keeps going if this tab closes. Otherwise the crawl runs in this browser
     and is saved to IndexedDB for the next visit here. */
  async function startServerSync(M, opt = {}) {
    const isCancelled = opt.isCancelled || (() => false);
    const onFill = opt.onFill || (() => {});
    const now = () => opt.now || Date.now();
    if (!M || !M.tid) return { have: 0, total: 0, done: true, source: 'server' };
    const urls = serverUrls(M.tid);
    if (!urls) return startFill(M, opt);
    let lastSeq = 0, es = null, pollTimer = null, stopped = false;
    const gate = predictionGate(M, now, opt.onPrediction);
    function report(extra) {
      const inv = gameInventory(M);
      const total = (extra && extra.total) || inv.total;
      const done = !!(extra && extra.done) || (inv.have >= total && total > 0);
      onFill({ have: inv.have, total, added: inv.have, done, source: 'server', state: extra && extra.state });
      return { have: inv.have, total, done, source: 'server' };
    }
    function maybePredict(force) { // returns a promise only when a refresh was started; await it when it must be finished
      try { return gate(gameInventory(M).have, force); } catch (e) { return null; }
    }
    async function pullSince() {
      const r = await fetch(urls.games + '?since=' + lastSeq + '&limit=200');
      if (!r.ok) return null;
      const j = await r.json();
      if (j.games && j.games.length) {
        for (const raw of j.games) {
          const g = raw && raw.src === 'game' && raw.moves ? raw : slimGame(raw);
          attachGame(M, g);
        }
      }
      if (j.next != null) lastSeq = j.next;
      else lastSeq += (j.games && j.games.length) || 0;
      return j;
    }
    async function catchUp() {
      let last = null;
      for (let i = 0; i < 200; i++) {
        if (isCancelled()) return last;
        const j = await pullSince();
        last = j;
        if (j) {
          maybePredict(false);
          const inv = gameInventory(M);
          const total = j.total || inv.total;
          report({ total, state: j.state, done: j.state === 'done' && inv.have >= total });
        }
        if (!j || !j.games || j.games.length < 200 || (j.next != null && j.seq != null && j.next >= j.seq)) return j;
      }
      return last;
    }
    function stopStream() {
      stopped = true;
      if (es) { try { es.close(); } catch (e) {} es = null; }
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }
    try {
      await fetch(urls.status).catch(() => null);
      await catchUp();
      await maybePredict(true);
      let st = report();
      if (st.done || isCancelled()) { stopStream(); return st; }

      const onTick = async (fromEvent) => {
        if (isCancelled() || stopped) { stopStream(); return; }
        try {
          if (!fromEvent) {
            const r = await fetch(urls.status);
            if (r.ok) fromEvent = await r.json();
          }
          await catchUp();
          await maybePredict(fromEvent && fromEvent.state === 'done');
          const inv = gameInventory(M);
          const total = (fromEvent && fromEvent.total) || inv.total;
          const done = (fromEvent && fromEvent.state === 'done' && inv.have >= total) || (inv.have >= total && total > 0);
          report({ total, done, state: fromEvent && fromEvent.state });
          if (done) stopStream();
        } catch (e) {}
      };

      if (typeof EventSource !== 'undefined') {
        try {
          es = new EventSource(urls.events);
          const onMsg = ev => {
            let data = null;
            try { data = JSON.parse(ev.data); } catch (e) {}
            onTick(data);
          };
          es.addEventListener('progress', onMsg);
          es.addEventListener('done', onMsg);
          es.onmessage = onMsg;
        } catch (e) { es = null; }
      }
      pollTimer = setInterval(() => { onTick(null); }, es ? 5000 : 2000);

      await new Promise(resolve => {
        const wait = setInterval(() => {
          if (stopped || isCancelled()) { clearInterval(wait); resolve(); }
        }, 250);
      });
      if (isCancelled()) stopStream();
      else {
        await catchUp().catch(() => {});
        await maybePredict(true);
      }
      return report({ done: gameInventory(M).have >= gameInventory(M).total });
    } catch (e) {
      stopStream();
      throw e;
    }
  }
  async function startFill(M, opt = {}) {
    const isCancelled = opt.isCancelled || (() => false);
    const onFill = opt.onFill || (() => {});
    const now = () => opt.now || Date.now();
    if (!M || !M.rounds) return { have: 0, total: 0, done: true };
    const ids = [];
    M.rounds.forEach(r => r.m.forEach(m => ids.push(m[3])));
    const missing = ids.filter(gid => {
      const g = M.games.get(gid);
      return !(g && g.src === 'game');
    });
    let inv = gameInventory(M);
    onFill({ have: inv.have, total: inv.total, added: 0, done: !missing.length });
    if (!missing.length || isCancelled()) { if (!missing.length && !isCancelled()) markRefreshed(M); return { ...inv, added: 0, done: true }; }
    const BATCH = 20;
    let added = 0;
    const gate = predictionGate(M, now, opt.onPrediction);
    for (let i = 0; i < missing.length; i += BATCH) {
      if (isCancelled()) break;
      const slice = missing.slice(i, i + BATCH);
      const games = await Promise.all(slice.map(gid => getGame(gid, { priority: 6, isCancelled, tid: M.tid, stale: !!(M.refresh && M.refresh.mode === 'cache') }).catch(e => {
        if (e && e.cancelled) throw e;
        if (M.errors) M.errors.push('Game ' + gid + ': ' + (e && e.message ? e.message : e));
        return null;
      })));
      if (isCancelled()) break;
      for (const g of games) attachGame(M, g);
      added += slice.length;
      inv = gameInventory(M);
      try { gate(inv.have, false); } catch (e) {}
      onFill({ have: inv.have, total: inv.total, added, done: false });
    }
    if (!isCancelled()) {
      try { await gate(inv.have, true); } catch (e) {}
    }
    inv = gameInventory(M);
    const done = inv.have >= inv.total || isCancelled();
    onFill({ have: inv.have, total: inv.total, added, done: !isCancelled() && inv.have >= inv.total });
    if (!isCancelled()) markRefreshed(M); // the whole pass ran: open games, status, rounds and players are as fresh as this visit (an open game never counts as `have`, so have < total is normal)
    return { ...inv, added, done: !isCancelled() && inv.have >= inv.total };
  }

  /* ---------- once-a-day refresh state (what the page shows, and the browser-only rule) ---------- */
  const refreshKey = tid => 'x:' + tid;
  function browserRefreshState(M, refreshedAt, mode, now) {
    return { source: 'browser', tid: M.tid, mode, refreshedAt, nextAt: refreshedAt == null ? null : refreshedAt + CFG.refreshMs,
      forceAt: refreshedAt == null ? null : refreshedAt + CFG.minForceMs, windowMs: CFG.refreshMs, minForceMs: CFG.minForceMs, serverNow: now, localAt: Date.now() };
  }
  /* Browser-only mode: the open data of this tournament is complete as of now (called when the games have been filled). Starts the daily window. */
  function markRefreshed(M) {
    if (!M || CFG.statusEndpoint || !M.refresh || M.refresh.source !== 'browser' || M.refresh.mode !== 'refreshing') return null;
    const t = clk();
    cacheSet(refreshKey(M.tid), { refreshedAt: t }, Infinity);
    M.refresh = browserRefreshState(M, t, 'refreshing-done', t);
    M.refresh.mode = 'cache';
    M.refresh.justRefreshed = true;
    return M.refresh;
  }
  /* The tournament's refresh state: { source, mode: 'cache' | 'refreshing', refreshedAt, nextAt, forceAt, windowMs, minForceMs, serverNow, localAt }.
     With the cache server it is the server's (GET status; the server starts a refresh there if one is due); otherwise this browser's. null when unknown. */
  async function refreshState(M) {
    if (!M || !M.tid) return null;
    const urls = serverUrls(M.tid);
    if (urls) {
      try {
        const r = await fetch(urls.status);
        if (!r.ok) return null;
        const j = await r.json();
        const f = j && j.refresh;
        if (!f) return null;
        return { source: 'server', tid: M.tid, mode: f.mode, refreshedAt: f.refreshedAt, nextAt: f.nextAt, forceAt: f.forceAt, windowMs: f.windowMs, minForceMs: f.minForceMs, serverNow: f.now, localAt: Date.now(), crawl: j.state };
      } catch (e) { return null; }
    }
    return M.refresh ? { ...M.refresh } : null;
  }
  /* Delete this tournament's open-game data from the browser cache (status, rounds, players, player clocks, unfinished games) so a deliberate refresh really refetches */
  async function forgetOpenData(M) {
    const tid = M.tid, keys = new Set();
    const re = new RegExp('^(?:[trp]:' + tid + '(?::\\d+)?|f:\\d+:' + tid + ')$');
    for (const k of mem.keys()) if (re.test(k)) keys.add(k);
    for (const k of metaIdx.keys()) if (re.test(k)) keys.add(k);
    if (sessionStore) sessionMeta().entries.forEach(e => { if (re.test(e.key)) keys.add(e.key); });
    if (M.games) for (const [gid, g] of M.games) if (!g.ended) keys.add('g:' + gid);
    keys.forEach(k => mem.delete(k));
    await persistDelete([...keys]);
    return keys.size;
  }
  /* "Refresh now": asks the server (or, in browser-only mode, forgets the daily-window mark) and clears the browser's copy of the open data.
     Refused with err.status 429 and err.retryAfterMs when the last refresh is less than minForceMs old. The caller reloads afterwards. */
  async function refreshNow(M) {
    const urls = serverUrls(M.tid);
    if (urls) {
      const r = await fetch(urls.refresh, { method: 'POST', headers: { 'X-OGS-Refresh': '1' } });
      let j = null; try { j = await r.json(); } catch (e) {}
      if (!r.ok) { const e = new Error((j && j.error) || ('HTTP ' + r.status)); e.status = r.status; e.retryAfterMs = (Number(r.headers.get('Retry-After')) || 0) * 1000; throw e; }
    } else {
      const x = await cacheGet(refreshKey(M.tid), true);
      const t = clk();
      if (x && x.refreshedAt != null && t - x.refreshedAt < CFG.minForceMs) {
        const e = new Error('Refreshed recently. Refresh now is available again in ' + Math.ceil((x.refreshedAt + CFG.minForceMs - t) / 60000) + ' min.');
        e.status = 429; e.retryAfterMs = x.refreshedAt + CFG.minForceMs - t; throw e;
      }
      mem.delete(refreshKey(M.tid)); await persistDelete([refreshKey(M.tid)]);
    }
    await forgetOpenData(M);
    return true;
  }

  async function analyze(tid, opt = {}) {
    const isCancelled = opt.isCancelled || (() => false);
    const progress = opt.onProgress || (() => {});
    const emit = opt.onUpdate || (() => {});
    const now = opt.now || clk();
    const sampleSize = opt.sampleSize || 80;
    const C = { isCancelled, tid, stale: false };
    const M = { tid, now, t: null, rounds: null, players: null, playersById: new Map(), games: new Map(), fulls: new Map(), roundInfo: [],
      currentRound: null, holdouts: [], staleResults: [], prediction: null, tournamentEnd: null, errors: [], pool: null, notes: [], refresh: null };
    const check = () => { if (isCancelled()) throw new Cancelled(); };
    const addGame = g => attachGame(M, g);
    await cacheReady();
    /* Once-a-day rule, browser-only mode: when this tournament's open data was refreshed less than refreshMs ago, everything is read from the
       browser cache (records past their TTL included) and nothing is fetched for it. With the cache server the server applies the rule
       (OGS.refreshState reads its answer). */
    if (!CFG.statusEndpoint) {
      const x = await cacheGet(refreshKey(tid), true);
      if (x && x.refreshedAt != null && Math.max(0, now - x.refreshedAt) < CFG.refreshMs) { C.stale = true; M.refresh = browserRefreshState(M, x.refreshedAt, 'cache', now); }
      else M.refresh = browserRefreshState(M, x && x.refreshedAt != null ? x.refreshedAt : null, 'refreshing', now);
    }

    const phase = { step: 1, steps: 6, msg: '', phaseDone: 0, phaseTotal: 0, frac: 0, indeterminate: true, workDone: 0, workTotal: 2 };
    let peakFrac = 0, planReady = false;
    function report(step, msg, phaseDone, phaseTotal) {
      if (step != null) phase.step = step;
      if (msg != null) phase.msg = msg;
      if (phaseDone != null) phase.phaseDone = phaseDone;
      if (phaseTotal != null) phase.phaseTotal = phaseTotal;
      phase.indeterminate = !planReady;
      if (planReady) {
        const raw = phase.workTotal ? phase.workDone / phase.workTotal : 0;
        peakFrac = Math.max(peakFrac, Math.min(0.99, raw));
        phase.frac = peakFrac;
      } else phase.frac = 0;
      progress(phase.msg, phase);
    }
    function addWork(n) { if (n) phase.workTotal += n; }
    function bump(n) { phase.workDone += (n == null ? 1 : n); report(); }

    report(1, 'loading tournament', 0, 1);
    M.t = await getTournament(tid, { priority: 0, ...C }); check();
    bump(1); report(1, 'loading tournament', 1, 1);
    emit('tournament', M);
    report(2, 'loading round tables', 0, 1);
    M.rounds = await getRounds(tid, { priority: 0, ...C }); check();
    // drop empty trailing rounds (OGS UI does the same: "server bugs that can create empty last rounds")
    while (M.rounds.length && !M.rounds[M.rounds.length - 1].m.length) M.rounds.pop();
    bump(1); report(2, 'loading round tables', 1, 1);
    emit('rounds', M);

    // Pull any games already cached in this browser so a repeat visit can show stats immediately.
    // Shared-server games are pulled after the first view is ready (startServerSync) so a large
    // cache does not delay standings and the round estimate.
    const allGids = [];
    M.rounds.forEach(r => r.m.forEach(m => allGids.push(m[3])));
    if (allGids.length) {
      report(2, 'loading games already cached in this browser', 0, 1);
      const cached = await cacheGetMany(allGids.map(id => 'g:' + id), C.stale);
      cached.forEach(addGame);
      const inv0 = gameInventory(M);
      if (inv0.have) report(2, `${inv0.have} of ${inv0.total} games already cached`, 1, 1);
    }

    // count remaining work so the progress bar can use real item weights
    const unfinished = [];
    M.rounds.forEach(r => r.m.forEach(m => { if (!parseResult(m[2])) unfinished.push({ round: r.n, black: m[0], white: m[1], gid: m[3] }); }));
    const pids = [...new Set(unfinished.flatMap(u => [u.black, u.white]))];
    const nRoundGames = M.rounds.filter(r => r.m.length).length;
    let nFinished = 0;
    M.rounds.forEach(r => r.m.forEach(m => { if (parseResult(m[2])) nFinished++; }));
    const sampleN = Math.min(sampleSize, nFinished);
    addWork(nRoundGames + pids.length + sampleN + 1 + 1); // finish + first players page
    planReady = true;

    // players: one bulk request with the cache server, else paged (100 per page) — runs alongside prediction work
    const playersPromise = (async () => {
      const got = await getPlayers(tid, { priority: 2, ...C }, (done, total) => { if (total > 1) addWork(total - 1); bump(done); });
      M.players = got.list;
      M.playersSource = got.source;
      for (const p of M.players) M.playersById.set(p.id, p);
      emit('players', M);
    })().catch(e => { if (!e.cancelled) { M.errors.push('Players: ' + e.message); emit('players', M); } });

    // round start dates: one game per round (all games of a round are created together — verified)
    report(3, nRoundGames ? `loading start dates for ${nRoundGames} rounds` : 'loading round start dates', 0, nRoundGames);
    let rd = 0;
    const roundFirst = await Promise.all(M.rounds.map(r => r.m.length ? getGame(r.m[0][3], { priority: 1, ...C }).then(g => {
      rd++; bump(1); report(3, `loading start dates for ${nRoundGames} rounds`, rd, nRoundGames); return g;
    }).catch(e => { rd++; bump(1); if (e.cancelled) return Promise.reject(e); return null; }) : null));
    check();
    roundFirst.forEach(addGame);
    M.roundInfo = M.rounds.map((r, i) => {
      const g = roundFirst[i];
      let finished = 0, ties = 0;
      for (const m of r.m) { const p = parseResult(m[2]); if (p) finished++; if (p === 'T') ties++; }
      return { n: r.n, start: g ? g.started : (i === 0 ? M.t.started : null), matches: r.m.length, finished, ties, byes: r.byes.length };
    });
    M.roundInfo.forEach((ri, i) => {
      const nxt = M.roundInfo[i + 1];
      ri.end = nxt ? nxt.start : (M.t.ended && ri.finished === ri.matches ? M.t.ended : null);
      ri.duration = ri.end && ri.start ? ri.end - ri.start : null;
    });
    emit('roundinfo', M);

    // current round + unfinished matches (unfinished / pids already counted after the round tables loaded)
    M.currentRound = M.t.ended ? null : (M.t.activeRound || (M.rounds.length ? M.rounds[M.rounds.length - 1].n : null));
    const sampleMatches = [];
    if (!M.t.ended && unfinished.length) {
      report(4, `loading clocks for ${unfinished.length} unfinished games`, 0, pids.length);
      let doneP = 0;
      await Promise.all(pids.map(pid => getFull(pid, tid, { priority: 1, ...C }).then(f => {
        M.fulls.set(pid, f); f.games.forEach(addGame);
        doneP++; bump(1); report(4, `loading clocks for ${unfinished.length} unfinished games`, doneP, pids.length);
      }).catch(e => { doneP++; bump(1); if (e.cancelled) throw e; M.errors.push(`Player ${pid}: ${e.message}`); })));
      check();
      // games not in anyone's active list: probably finished but the round table isn't updated yet
      const missing = unfinished.filter(u => !M.games.has(u.gid));
      if (missing.length) {
        addWork(missing.length);
        let md = 0;
        report(4, `loading ${missing.length} games not in a live player list`, 0, missing.length);
        await Promise.all(missing.map(u => getGame(u.gid, { priority: 1, ...C }).then(g => {
          addGame(g); md++; bump(1); report(4, `loading ${missing.length} games not in a live player list`, md, missing.length);
        }).catch(e => { md++; bump(1); if (e.cancelled) throw e; M.errors.push(`Game ${u.gid}: ${e.message}`); })));
      }
      check();
      for (const u of unfinished) {
        const g = M.games.get(u.gid);
        if (!g) continue;
        if (g.ended) { M.staleResults.push({ ...u, game: g }); continue; }
        M.holdouts.push({ ...u, game: g });
      }
    }
    // sample of finished games for pace + length distributions (current round first, then earlier rounds)
    const finCur = [], finPrev = [];
    M.rounds.forEach(r => r.m.forEach(m => { if (parseResult(m[2])) (r.n === M.currentRound ? finCur : finPrev).push({ round: r.n, gid: m[3] }); }));
    // completed rounds are an unbiased record of how long games run; the current round's finished games are biased toward quick games
    const curShare = finPrev.length ? Math.floor(sampleSize * 0.4) : sampleSize;
    let s1 = pickSample(finCur, curShare, tid), s2 = pickSample(finPrev, sampleSize - s1.length, tid + 1);
    if (s1.length + s2.length < sampleSize) s1 = pickSample(finCur, sampleSize - s2.length, tid);
    sampleMatches.push(...s1, ...s2);
    if (!unfinished.length) report(4, 'no unfinished games to check', 1, 1);
    if (sampleMatches.length !== sampleN) addWork(sampleMatches.length - sampleN);
    report(5, sampleMatches.length ? `loading a sample of ${sampleMatches.length} finished games` : 'no finished games to sample', 0, sampleMatches.length);
    let sd = 0;
    const sampleGames = (await Promise.all(sampleMatches.map(s => getGame(s.gid, { priority: 2, ...C }).then(g => {
      sd++; bump(1); report(5, `loading a sample of ${sampleMatches.length} finished games`, sd, sampleMatches.length); return g;
    }).catch(e => { sd++; bump(1); if (e.cancelled) throw e; return null; })))).filter(Boolean);
    check();
    sampleGames.forEach(addGame);
    for (const g of roundFirst) if (g && g.ended && !sampleGames.includes(g)) sampleGames.push(g);
    M.sampleIds = new Set(sampleGames.map(g => g.id));
    const allFin = [...M.games.values()].filter(g => g.ended && g.moves);
    M.pool = buildPool(allFin.length ? allFin : sampleGames);

    // prediction
    report(6, 'computing the prediction', 0, 1);
    if (M.holdouts.length) {
      for (const h of M.holdouts) h.cs = gameClockState(h.game, M.fulls, M.t, now);
      M.prediction = (ASSUME.model === 'analog' ? predictAnalog : predict)({ holdouts: M.holdouts, pool: M.pool, now, seed: tid });
      const cur = M.roundInfo.find(r => r.n === M.currentRound);
      const past = M.roundInfo.filter(r => r.duration != null).map(r => r.duration);
      if (cur && cur.start) past.push(M.prediction.p50 - cur.start); // the current round's simulated length counts as one more example
      const numRounds = M.t.type === 'roundrobin' ? 1 : num(M.t.settings.num_rounds);
      M.tournamentEnd = predictTournamentEnd({ roundEnds: M.prediction.roundEnds, remainingRounds: numRounds != null && M.currentRound != null ? Math.max(0, numRounds - M.currentRound) : null,
        pastDurations: past, currentRoundStart: cur ? cur.start : now });
    }
    emit('prediction', M);
    report(6, 'finishing the player list', 0, 1);
    await playersPromise;
    check();
    bump(1);
    report(6, 'Done.', 1, 1);
    emit('done', M);
    return M;
  }
  function seriesOf(g) {
    const cum = new Float64Array(g.moves.length + 1);
    for (let i = 0; i < g.moves.length; i++) cum[i + 1] = cum[i] + Math.max(0, g.moves[i][2] || 0);
    const dur = Math.max(g.ended - g.started, cum[g.moves.length]);
    return { id: g.id, T: g.moves.length, cum, dur, sd: scoringTail(g, cum[g.moves.length], dur) };
  }
  /* time spent in the scoring phase of a game that ended by score (two final passes, no timeout/resignation/DQ): from the second
     pass to the end. null for every other game. */
  function scoringTail(g, cumEnd, dur) {
    const mv = g.moves, n = mv.length;
    if (n < 2 || !g.ended || !(mv[n - 1][0] < 0 && mv[n - 1][1] < 0 && mv[n - 2][0] < 0 && mv[n - 2][1] < 0)) return null;
    if (/timeout|resign|disqual|cancel|abandon/i.test(g.outcome || '')) return null;
    return Math.max(0, dur - cumEnd);
  }
  function buildPool(games) {
    // annulled games are kept: they still ended at a real time, and that is what matters for when a round ends
    const fin = games.filter(g => g.ended && g.moves);
    const series = fin.filter(g => g.started && g.ended > g.started).map(seriesOf);
    return { moveTimes: fin.flatMap(g => g.moves.map(m => m[2]).filter(t => t > 0)), totals: fin.map(g => g.moves.length), games: fin.length,
      durations: fin.map(g => g.ended - g.started).filter(d => d > 0), series };
  }

  /* Local hour + weekend flag for a UTC time in an IANA time zone.
     Building an Intl.DateTimeFormat is slow, and the trophies ask for this once or twice per move
     (millions of times for a big tournament), so formatters are cached and, because a zone's UTC offset
     only changes at a few instants a year, the offset is looked up once per (zone, day). A day that
     contains an offset change goes through the exact formatter path. Results match the old per-call
     formatter (checked in scratch/check-localparts.cjs). */
  const TZ_FMT = new Map(), TZ_OFF_FMT = new Map(), TZ_DAY_OFF = new Map();
  function tzPartsFormatter(tz) {
    let f = TZ_FMT.get(tz);
    if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23', weekday: 'short' }); TZ_FMT.set(tz, f); }
    return f;
  }
  function tzOffsetMs(ms, tz) { // local minus UTC, in ms (whole seconds)
    let f = TZ_OFF_FMT.get(tz);
    if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); TZ_OFF_FMT.set(tz, f); }
    const v = {};
    for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') v[p.type] = Number(p.value);
    return Date.UTC(v.year, v.month - 1, v.day, v.hour % 24, v.minute, v.second) - Math.floor(ms / 1000) * 1000;
  }
  function localParts(ms, tz) {
    try {
      if (!Number.isFinite(ms)) return null;
      let off;
      if (tz === 'UTC') off = 0;
      else {
        const day = Math.floor(ms / DAY), key = tz + '|' + day;
        off = TZ_DAY_OFF.get(key);
        if (off === undefined) {
          const a = tzOffsetMs(day * DAY, tz), b = tzOffsetMs(day * DAY + DAY - 1, tz);
          off = a === b ? a : null;
          if (TZ_DAY_OFF.size > 200000) TZ_DAY_OFF.clear();
          TZ_DAY_OFF.set(key, off);
        }
      }
      if (off != null) {
        const lt = ms + off;
        const wd = ((Math.floor(lt / DAY) + 4) % 7 + 7) % 7; // 0 = Sunday (1970-01-01 was a Thursday)
        return { hour: Math.floor((((lt % DAY) + DAY) % DAY) / HOUR), weekend: wd === 0 || wd === 6 };
      }
      const parts = tzPartsFormatter(tz).formatToParts(new Date(ms));
      const hour = Number((parts.find(p => p.type === 'hour') || {}).value);
      const wd = ((parts.find(p => p.type === 'weekday') || {}).value || '').slice(0, 3);
      return { hour, weekend: wd === 'Sat' || wd === 'Sun' };
    } catch (e) { return null; }
  }

  /* winner of a fetched game */
  /* Who won, as the tournament counts it. OGS's `annulled` flag only means the game did not change ratings: in the round tables
     such games keep their result (all 106 annulled games in a 459-game 59567 sample have the same winner there), and the
     termination-api records (1.5.1) do not carry the flag at all. So it is not used for results or stats (from 1.5.1). */
  function gameWinner(g) {
    if (!g.ended) return null;
    if (g.blackLost && !g.whiteLost) return 'white';
    if (g.whiteLost && !g.blackLost) return 'black';
    return 'tie';
  }

  /* ---------- round dashboard numbers (the panels in the tournament director's dashboards) ----------
     Everything here comes from the round tables (who played whom, and the result), the players list (disqualified /
     withdrew flags) and, only for dates, the finished games loaded so far. Definitions:
       completed game  = a match in the round table with a result (a win for either side, or a tie)
       % completed     = completed games / games the player (or group) was assigned in that round
       group           = a set of players linked by games in the round (connected components of the match graph; OGS does
                         not name groups in the round table). Only used when the round really is made of small groups.
       performance     = wins - losses over the player's completed games in that round (ties count for neither)
       left the tournament (date) = OGS only gives a current flag, never a date, so a disqualified player is dated by the
                         end of their earliest game lost on time, and a player who withdrew by the end of their earliest
                         game lost by resignation, among the games loaded so far. Players without such a game are counted
                         in the totals but not on the timeline. */
  const DASH_BINS = 12; // 0%, (0-10], ..., (80-90], (90-100), 100%
  function pctBin(done, total) { if (!total) return -1; if (!done) return 0; return done >= total ? DASH_BINS - 1 : 1 + Math.min(9, Math.floor(done / total * 10)); }
  function trailingAvg(a, win) {
    const out = new Float32Array(a.length); let sum = 0;
    for (let i = 0; i < a.length; i++) { sum += a[i]; if (i >= win) sum -= a[i - win]; out[i] = sum / Math.min(win, i + 1); }
    return out;
  }
  function dayBuckets(t0, now) { return Math.min(4000, Math.max(1, Math.floor((now - t0) / DAY) + 1)); }
  function roundDashboard(M, n, now) {
    const r = M && M.rounds && M.rounds.find(x => x.n === n);
    if (!r || !r.m.length) return null;
    now = now || M.now || Date.now();
    const ri = (M.roundInfo || []).find(x => x.n === n) || {};
    const idx = new Map(), asg = [], dn = [], wn = [], ls = [], par = [];
    const find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    const at = id => { let i = idx.get(id); if (i === undefined) { i = asg.length; idx.set(id, i); asg.push(0); dn.push(0); wn.push(0); ls.push(0); par.push(i); } return i; };
    let B = 0, W = 0, T = 0, open = 0;
    for (const m of r.m) {
      const p = parseResult(m[2]), ib = at(m[0]), iw = at(m[1]);
      asg[ib]++; asg[iw]++;
      const a = find(ib), b = find(iw); if (a !== b) par[a] = b;
      if (p) { dn[ib]++; dn[iw]++; if (p === 'B') { B++; wn[ib]++; ls[iw]++; } else if (p === 'W') { W++; wn[iw]++; ls[ib]++; } else T++; } else open++;
    }
    const P = asg.length;
    let maxAsg = 0; for (let i = 0; i < P; i++) if (asg[i] > maxAsg) maxAsg = asg[i];
    const perf = new Map(), diff = new Map(), playerBins = new Int32Array(DASH_BINS);
    let maxPerf = 0;
    for (let i = 0; i < P; i++) {
      const k = dn[i] * 1000 + wn[i]; const c = (perf.get(k) || 0) + 1; perf.set(k, c); if (c > maxPerf) maxPerf = c;
      if (dn[i] > 0) { const d = wn[i] - ls[i]; diff.set(d, (diff.get(d) || 0) + 1); }
      playerBins[pctBin(dn[i], asg[i])]++;
    }
    // groups
    const gAsg = new Map(), gDone = new Map(), gSize = new Map();
    for (let i = 0; i < P; i++) { const g = find(i); gSize.set(g, (gSize.get(g) || 0) + 1); gAsg.set(g, (gAsg.get(g) || 0) + asg[i]); gDone.set(g, (gDone.get(g) || 0) + dn[i]); }
    const sizes = [...gSize.values()].sort((x, y) => x - y);
    let groups = null;
    if (sizes.length >= 2 && sizes[sizes.length >> 1] >= 3 && maxAsg >= 2) {
      const bins = new Int32Array(DASH_BINS); let allDone = 0, none = 0;
      for (const g of gSize.keys()) { const t = gAsg.get(g) / 2, d = gDone.get(g) / 2; bins[pctBin(d, t)]++; if (d >= t) allDone++; if (!d) none++; }
      groups = { count: gSize.size, bins, allDone, none, maxSize: sizes[sizes.length - 1], minSize: sizes[0] };
    }
    // timeline (dates need the finished games to be loaded)
    let series = null;
    const t0 = ri.start || null;
    if (t0 && t0 < now) {
      const nb = dayBuckets(t0, now);
      const bw = new Int32Array(nb), ww = new Int32Array(nb), tw = new Int32Array(nb);
      let dated = 0;
      for (const m of r.m) {
        const p = parseResult(m[2]); if (!p) continue;
        const g = M.games.get(m[3]); if (!g || !g.ended) continue;
        let d = Math.floor((g.ended - t0) / DAY); d = d < 0 ? 0 : d >= nb ? nb - 1 : d;
        (p === 'B' ? bw : p === 'W' ? ww : tw)[d]++; dated++;
      }
      const done = new Float32Array(nb); for (let i = 0; i < nb; i++) done[i] = bw[i] + ww[i] + tw[i];
      series = { t0, nb, black: bw, white: ww, tie: tw, dated, undated: B + W + T - dated, avg: trailingAvg(done, 7) };
    }
    return { n, total: r.m.length, B, W, T, open, involved: P, maxAsg, perf, maxPerf, diff, playerBins, groups, series };
  }
  /* Tournament-wide: who has left, and (approximately, see above) when. */
  function playersGoneDashboard(M, now) {
    if (!M || !M.players || !M.players.length) return null;
    now = now || M.now || Date.now();
    const ri0 = (M.roundInfo || []).find(x => x.start);
    const t0 = ri0 ? ri0.start : (M.t && M.t.started) || null;
    let dq = 0, wd = 0;
    const dqSet = new Set(), wdSet = new Set();
    for (const p of M.players) { if (p.dq) { dq++; dqSet.add(p.id); } else if (p.resigned) { wd++; wdSet.add(p.id); } }
    const out = { total: M.players.length, dq, withdrew: wd, playing: M.players.length - dq - wd, series: null };
    if (!t0 || t0 >= now || !(dq + wd)) return out;
    const dqAt = new Map(), wdAt = new Map();
    for (const g of M.games.values()) {
      if (!g.ended || !g.outcome) continue;
      const loser = g.blackLost && !g.whiteLost ? g.black : g.whiteLost && !g.blackLost ? g.white : null;
      if (!loser) continue;
      const o = g.outcome;
      if (dqSet.has(loser.id) && /^timeout/i.test(o)) { const c = dqAt.get(loser.id); if (c === undefined || g.ended < c) dqAt.set(loser.id, g.ended); }
      else if (wdSet.has(loser.id) && /^resignation/i.test(o)) { const c = wdAt.get(loser.id); if (c === undefined || g.ended < c) wdAt.set(loser.id, g.ended); }
    }
    const nb = dayBuckets(t0, now), dd = new Float32Array(nb), wdd = new Float32Array(nb);
    const put = (map, arr) => { for (const t of map.values()) { let d = Math.floor((t - t0) / DAY); d = d < 0 ? 0 : d >= nb ? nb - 1 : d; arr[d]++; } };
    put(dqAt, dd); put(wdAt, wdd);
    const cum = a => { const c = new Float32Array(a.length); let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; c[i] = s; } return c; };
    out.series = { t0, nb, dqCum: cum(dd), wdCum: cum(wdd), dqAvg: trailingAvg(dd, 7), wdAvg: trailingAvg(wdd, 7), dqDated: dqAt.size, wdDated: wdAt.size };
    return out;
  }

  /* ---------- rating histories: rank over time ----------
     The cache server hands us each player's rating history as compact rows [ended(unix s), rating, deviation,
     opponentRating, outcome, handicap] (oldest first; rating is the rating AFTER that game; outcome 1 won, 0 lost,
     -1 = account's initial rating). packHistory() turns them into typed arrays, so 2,000+ players cost a few MB and
     nothing per point is an object. Rank = OGS's formula ratingToRank (exact: it reproduces the `ranking` OGS
     reports for 2,205 of 2,230 players of tournament 59567 to 1e-6; the other 25 sit on the tournament's rank limits). */
  function packHistory(id, rows, fetched) {
    const n = rows.length;
    const H = { id, n, f: fetched || 0, t: new Uint32Array(n), r: new Float32Array(n), k: new Float32Array(n), d: new Float32Array(n), o: new Int16Array(n), w: new Int8Array(n), h: new Int8Array(n), band: null };
    for (let i = 0; i < n; i++) {
      const x = rows[i];
      H.t[i] = x[0]; H.r[i] = x[1]; H.k[i] = ratingToRank(x[1]); H.d[i] = x[2]; H.o[i] = x[3] || 0;
      H.w[i] = x[4] === 1 ? 1 : x[4] === 0 ? 0 : x[4] < 0 ? -1 : 2; // 2 = anything in between (a draw)
      H.h[i] = x[5] || 0;
    }
    return H;
  }
  /* index of the last row at or before tSec (-1 when the player had no rating yet) */
  function histIdxAt(H, tSec) {
    let lo = 0, hi = H.n - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (H.t[m] <= tSec) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans;
  }
  /* How many players have each whole rank (bin = floor of rank: 0 = 30k … 29 = 1k, 30 = 1d …; the last bin takes everything above)
     at each of the sorted times (unix seconds). A player counts from their first rated game on. */
  function rankDistribution(hists, times, nb = 42) {
    const nt = times.length, P = hists.length;
    const counts = new Uint16Array(nt * nb), n = new Uint16Array(nt), tmp = new Float32Array(nt * Math.max(1, P));
    for (const H of hists) {
      let j = -1;
      for (let ti = 0; ti < nt; ti++) {
        const t = times[ti];
        while (j + 1 < H.n && H.t[j + 1] <= t) j++;
        if (j < 0) continue;
        const k = H.k[j]; let b = Math.floor(k); b = b < 0 ? 0 : b >= nb ? nb - 1 : b;
        counts[ti * nb + b]++; tmp[ti * P + n[ti]] = k; n[ti]++;
      }
    }
    const q10 = new Float32Array(nt), med = new Float32Array(nt), q90 = new Float32Array(nt);
    for (let ti = 0; ti < nt; ti++) {
      const m = n[ti]; if (!m) continue;
      const a = tmp.subarray(ti * P, ti * P + m); a.sort();
      q10[ti] = a[Math.floor(0.1 * (m - 1))]; med[ti] = a[Math.floor(0.5 * (m - 1))]; q90[ti] = a[Math.floor(0.9 * (m - 1))];
    }
    return { nt, nb, times, counts, n, q10, med, q90 };
  }
  /* Per pixel column: lowest/highest rank (and the ±deviation band) the player had in that column's time span.
     The rating is a step function, so a column with no new game carries the previous value across. */
  function rankColumns(H, t0, t1, cols) {
    if (!H.band) {
      H.band = { lo: new Float32Array(H.n), hi: new Float32Array(H.n) };
      for (let i = 0; i < H.n; i++) { H.band.lo[i] = ratingToRank(H.r[i] - H.d[i]); H.band.hi[i] = ratingToRank(H.r[i] + H.d[i]); }
    }
    const lo = new Float32Array(cols), hi = new Float32Array(cols), blo = new Float32Array(cols), bhi = new Float32Array(cols), has = new Uint8Array(cols);
    let prev = histIdxAt(H, t0);
    for (let c = 0; c < cols; c++) {
      const tb = t0 + (t1 - t0) * (c + 1) / cols;
      const end = histIdxAt(H, tb);
      if (end < 0) continue;
      const from = prev >= 0 ? prev : 0;
      let a = 1e9, b = -1e9, ba = 1e9, bb = -1e9;
      for (let i = from; i <= end; i++) {
        const k = H.k[i]; if (k < a) a = k; if (k > b) b = k;
        const x = H.band.lo[i], y = H.band.hi[i]; if (x < ba) ba = x; if (y > bb) bb = y;
      }
      lo[c] = a; hi[c] = b; blo[c] = ba; bhi[c] = bb; has[c] = 1; prev = end;
    }
    return { lo, hi, blo, bhi, has };
  }
  /* ---- neutral per-player rank summary around a reference date T (normally the tournament's start) ----
     rank at T, rank P.windowDays days earlier, rank at the end (tournament end, or now), the changes between them (positive = rank rose),
     and games / losses in the window before T and from T to the end. Nothing is scored or judged. */
  const RK_DEFAULTS = { windowDays: 60 };
  function rankSummary(H, Tms, endMs, P) {
    const W = (P && P.windowDays != null ? P.windowDays : RK_DEFAULTS.windowDays) * 86400, T = Tms / 1000;
    const iT = histIdxAt(H, T); if (iT < 0) return null;
    const iW = histIdxAt(H, T - W), iE = Math.max(iT, histIdxAt(H, (endMs == null ? Tms : endMs) / 1000));
    let gn = 0, gl = 0, dn = 0, dl = 0;
    for (let i = iW + 1; i <= iT; i++) { const w = H.w[i]; if (w < 0) continue; gn++; if (w === 0) gl++; }
    for (let i = iT + 1; i <= iE; i++) { const w = H.w[i]; if (w < 0) continue; dn++; if (w === 0) dl++; }
    const kStart = H.k[iT], kBefore = iW >= 0 ? H.k[iW] : null, kEnd = H.k[iE];
    return { id: H.id, kStart, kBefore, changeBefore: kBefore == null ? null : kStart - kBefore, kEnd, changeDuring: kEnd - kStart, gn, gl, dn, dl, dev: H.d[iT], settling: H.d[iT] >= 160, rows: H.n };
  }
  /* the rated games in the window before T, for the drill-down list */
  function rankGames(H, Tms, P) {
    const W = (P && P.windowDays != null ? P.windowDays : RK_DEFAULTS.windowDays) * 86400, T = Tms / 1000, iT = histIdxAt(H, T), iW = histIdxAt(H, T - W), out = [];
    for (let i = iW + 1; i <= iT; i++) {
      if (H.w[i] < 0) continue;
      out.push({ t: H.t[i] * 1000, won: H.w[i] === 1, drew: H.w[i] === 2, before: i > 0 ? H.k[i - 1] : H.k[i], after: H.k[i], oppK: H.o[i] > 0 ? ratingToRank(H.o[i]) : null, handicap: H.h[i] });
    }
    return out;
  }
  function rankTable(hists, Tms, endMs, P) {
    const rows = [];
    for (const H of hists) { const s = rankSummary(H, Tms, endMs, P); if (s) rows.push(s); }
    const med = a => { const v = a.filter(x => x != null).sort((x, y) => x - y); return v.length ? v[Math.floor(0.5 * (v.length - 1))] : null; };
    return { rows, field: { n: rows.length, medianBefore: med(rows.map(r => r.changeBefore)), medianDuring: med(rows.map(r => r.changeDuring)) } };
  }
  /* ---- fetching them from the cache server (rating histories cannot be fetched from a browser: OGS sends no CORS headers for them) ---- */
  function ratingUrls(tid) {
    const st = CFG.statusEndpoint; if (!st) return null;
    const base = (st.endsWith('/') ? st : st + '/') + tid + '/ratings';
    return { status: base + '/status', start: base + '/start', list: base, one: base + '/player/' };
  }
  async function ratingStatus(tid, opt = {}) {
    const u = ratingUrls(tid); if (!u) return null;
    try { const r = await fetch(opt.start ? u.start : u.status, opt.start ? { method: 'POST' } : undefined); return r.ok || r.status === 202 ? await r.json() : null; } catch (e) { return null; }
  }
  /* One player's history, on demand (the Player view). The server returns it from its cache or fetches just that player at the front of
     its queue, with or without a full crawl running. Kept in M.histOne (NOT in M.hist, which is the field-wide set the Rank history card
     describes: one player must not look like a field). Resolves to the packed history, or throws with a readable message. */
  function pullPlayerRating(M, pid, opt = {}) {
    const u = ratingUrls(M.tid); if (!u) return Promise.reject(new Error('needs the cache server'));
    if (!M.histOne) { M.histOne = new Map(); M.histOneP = new Map(); }
    if (M.histOne.has(pid)) return Promise.resolve(M.histOne.get(pid));
    if (M.histOneP.has(pid)) return M.histOneP.get(pid);
    const p = (async () => {
      const r = await fetch(u.one + pid);
      if (!r.ok) { let m = 'HTTP ' + r.status; try { const j = await r.json(); if (j && j.error) m = j.error; } catch (e) {} throw new Error(m); }
      const j = await r.json();
      const H = packHistory(j.id, j.rows, j.f);
      M.histOne.set(pid, H);
      if (!j.cached) await pullAnnulledMarks(M); // a newly fetched history can mark this player's games (1.5.2)
      return H;
    })().finally(() => M.histOneP.delete(pid));
    M.histOneP.set(pid, p);
    return p;
  }
  /* Pull every history the server has so far into M.hist (Map id → packed arrays). Resumable through M.histSeq. */
  async function pullRatings(M, opt = {}) {
    const u = ratingUrls(M.tid); if (!u) return 0;
    if (!M.hist) { M.hist = new Map(); M.histSeq = 0; M.histVer = 0; }
    let added = 0;
    for (let guard = 0; guard < 400; guard++) {
      if (opt.isCancelled && opt.isCancelled()) break;
      const r = await fetch(u.list + '?since=' + M.histSeq + '&limit=250');
      if (!r.ok) break;
      const j = await r.json();
      if (j.seq < M.histSeq) { M.histSeq = 0; continue; } // server order was rebuilt: start over (replaces entries)
      for (const it of j.items || []) { M.hist.set(it.id, packHistory(it.id, it.rows, it.f)); added++; }
      M.histSeq = j.next; M.histVer++;
      if (opt.onBatch) opt.onBatch(M.hist.size, j.total);
      if (j.next >= j.seq) break;
    }
    if (added) await pullAnnulledMarks(M); // new histories can mark more games
    return added;
  }

  /* ---------- favorites & recently viewed tournaments (1.6.0) ----------
     Kept in this browser only (localStorage), never on the server. One key holds both lists:
       { v: 1, fav: [{ id, name, at }], recent: [{ id, name, at }], collapsed }
     Recents: most recent first, one entry per tournament, at most RECENT_MAX. Favorites: newest star first, kept until unstarred (at most
     FAV_MAX). A name is refreshed whenever the tournament is loaded again. When localStorage is missing or refuses writes (private mode,
     quota, file:// in some browsers) the lists live in memory for this page. Anything malformed in storage is dropped, not trusted. */
  const TOURLIST_KEY = 'ogs-stats:tournaments:v1', RECENT_MAX = 15, FAV_MAX = 100, NAME_MAX = 200;
  function tourEntry(x) {
    const id = intId(x && x.id); if (!id) return null;
    let name = x.name == null ? '' : String(x.name).replace(/\s+/g, ' ').trim();
    if (name.length > NAME_MAX) name = name.slice(0, NAME_MAX - 1) + '…';
    const at = Number(x.at); return { id, name, at: Number.isFinite(at) && at > 0 ? at : 0 };
  }
  function tourListClean(d) {
    const list = (a, max) => { const out = [], seen = new Set(); for (const x of Array.isArray(a) ? a : []) { const e = tourEntry(x); if (e && !seen.has(e.id)) { seen.add(e.id); out.push(e); if (out.length >= max) break; } } return out; };
    d = d && typeof d === 'object' ? d : {};
    return { v: 1, fav: list(d.fav, FAV_MAX), recent: list(d.recent, RECENT_MAX), collapsed: !!d.collapsed };
  }
  function createTourList(storage, opt = {}) {
    const now = opt.now || (() => Date.now());
    let st = storage; try { if (st) { const k = TOURLIST_KEY + ':probe'; st.setItem(k, '1'); st.removeItem(k); } } catch (e) { st = null; }
    let mem = null;
    const read = () => { if (!st) return mem || (mem = tourListClean(null)); try { return tourListClean(JSON.parse(st.getItem(TOURLIST_KEY) || 'null')); } catch (e) { return tourListClean(null); } };
    const write = d => { d = tourListClean(d); if (st) { try { st.setItem(TOURLIST_KEY, JSON.stringify(d)); return d; } catch (e) { st = null; } } mem = d; return d; };
    const rename = (a, e) => { for (const x of a) if (x.id === e.id && e.name) x.name = e.name; };
    return {
      key: TOURLIST_KEY, persistent: () => !!st,
      get: read,
      isFav: id => read().fav.some(x => x.id === intId(id)),
      visit(t) { const e = tourEntry(Object.assign({}, t, { at: now() })); if (!e) return read(); const d = read();
        const old = d.recent.find(x => x.id === e.id); if (!e.name && old) e.name = old.name;
        d.recent = [e].concat(d.recent.filter(x => x.id !== e.id)).slice(0, RECENT_MAX); rename(d.fav, e); return write(d); },
      setFav(t, on) { const e = tourEntry(Object.assign({}, t, { at: now() })); if (!e) return read(); const d = read();
        const had = d.fav.find(x => x.id === e.id);
        if (on && !had) { if (!e.name) { const r = d.recent.find(x => x.id === e.id); if (r) e.name = r.name; } d.fav = [e].concat(d.fav).slice(0, FAV_MAX); }
        else if (on && had) rename(d.fav, e);
        else if (!on) d.fav = d.fav.filter(x => x.id !== e.id);
        return write(d); },
      toggleFav(t) { const id = intId(t && t.id); return this.setFav(t, !read().fav.some(x => x.id === id)); },
      removeRecent(id) { id = intId(id); const d = read(); d.recent = d.recent.filter(x => x.id !== id); return write(d); },
      setCollapsed(c) { const d = read(); d.collapsed = !!c; return write(d); },
      clear() { return write(null); }
    };
  }

  /* ---------- go board replay for thumbnails ---------- */
  function boardPosition(g, upto) {
    const W = g.width || 19, H = g.height || 19;
    const b = new Int8Array(W * H);
    const dec = s => { const out = []; for (let i = 0; i + 1 < (s || '').length; i += 2) out.push([s.charCodeAt(i) - 97, s.charCodeAt(i + 1) - 97]); return out; };
    if (g.initial) { dec(g.initial.black).forEach(([x, y]) => { if (x >= 0 && y >= 0 && x < W && y < H) b[y * W + x] = 1; }); dec(g.initial.white).forEach(([x, y]) => { if (x >= 0 && y >= 0 && x < W && y < H) b[y * W + x] = 2; }); }
    const nb = i => { const x = i % W, y = (i / W) | 0, r = []; if (x > 0) r.push(i - 1); if (x < W - 1) r.push(i + 1); if (y > 0) r.push(i - W); if (y < H - 1) r.push(i + W); return r; };
    function group(i) { const c = b[i], seen = new Set([i]), st = [i]; let libs = 0; const libSet = new Set();
      while (st.length) { const j = st.pop(); for (const k of nb(j)) { if (b[k] === 0) libSet.add(k); else if (b[k] === c && !seen.has(k)) { seen.add(k); st.push(k); } } }
      libs = libSet.size; return { stones: seen, libs }; }
    const hcFree = g.handicap > 1 && (!g.initial || !g.initial.black);
    let color = g.initialPlayer === 'white' ? 2 : 1, last = null;
    const n = upto == null ? g.moves.length : Math.min(upto, g.moves.length);
    for (let i = 0; i < n; i++) {
      const [x, y] = g.moves[i];
      if (x >= 0 && y >= 0 && x < W && y < H) {
        const idx = y * W + x; b[idx] = color; last = idx;
        const opp = color === 1 ? 2 : 1;
        for (const k of nb(idx)) if (b[k] === opp) { const gr = group(k); if (gr.libs === 0) gr.stones.forEach(s => { b[s] = 0; }); }
        const self = group(idx); if (self.libs === 0) self.stones.forEach(s => { b[s] = 0; });
      }
      if (!(hcFree && i < g.handicap - 1)) color = color === 1 ? 2 : 1;
    }
    return { W, H, b, last };
  }

  return { esc, num, intId, rankLabel, ratingToRank, rankToRating, rankTenths, boundedRank, rankFromRatings, fmtDur, fmtDate, fmtInt, quantile, median, parseResult, analyze, getGame, getFull,
    stats, listeners, dropQueued, gameWinner, boardPosition, activeBetween, wallForActive, gameClockState, roundDashboard, playersGoneDashboard, packHistory, histIdxAt, rankDistribution, rankColumns, rankSummary, rankGames, rankTable, RK_DEFAULTS, ratingUrls, ratingStatus, pullRatings, pullPlayerRating, predict, predictAnalog, buildPool, vacPolicy, ASSUME, BACKTEST, DAY, YEAR, HOUR, Cancelled,
    refreshState, refreshNow, markRefreshed, forgetOpenData,
    configure, configureFromPage, detectServer, pageDirUrl, resourceUrl, cacheReady, cacheGet, cacheSet, cacheGetMany, cacheStats, cacheClear, pickEvictions,
    startFill, startServerSync, refreshPrediction, refreshPredictionAsync, predictionGate, predWorkerSource, predItem, predWorkerStats: () => ({ ...PRED.stats, lastCost: PRED.lastCost, worker: PRED.stats.worker, failed: PRED.failed }), attachGame, gameInventory, slimGame, slimTermGame, isTermGame, sideRank, createTourList, tourListClean, TOURLIST_KEY, RECENT_MAX, setAnnulledMarks, pullAnnulledMarks, annulledMark, countsForUpsets, annulledTally, slimPlayersPage, slimPlayersAll, getPlayers, localParts };
})();
if (typeof module !== 'undefined') module.exports = OGS;
