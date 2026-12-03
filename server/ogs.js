'use strict';

const OGS_API = 'https://online-go.com/api/v1/';
// Rating histories are not in the JSON API: OGS serves them as tab-separated text from the termination API.
const OGS_TERM = 'https://online-go.com/termination-api/';
const UA = 'ogs-tournament-stats/1.0 (self-hosted shared cache; +https://online-go.com)';

function normalizeApiPath(p) {
  if (typeof p !== 'string' || !p) return null;
  if (p.includes('\0')) return null;
  let s = p.trim();
  if (/^[a-zA-Z][a-zA-Z+.-]*:/.test(s)) return null; // no URLs / schemes
  s = s.replace(/^\/+/, '');
  if (s.startsWith('api/v1/')) s = s.slice('api/v1/'.length);
  if (s.includes('?')) {
    const i = s.indexOf('?');
    let path = s.slice(0, i);
    const qs = s.slice(i + 1);
    try { path = decodeURIComponent(path); } catch (e) { return null; }
    s = path + '?' + qs;
  } else {
    try { s = decodeURIComponent(s); } catch (e) { return null; }
  }
  if (s.includes('..') || s.includes('\\') || s.includes('\0') || s.includes('//')) return null;
  if (/^[a-zA-Z][a-zA-Z+.-]*:/.test(s)) return null;
  s = s.replace(/^\/+/, '');
  if (/^tournaments\/\d+$/.test(s)) return s;
  if (/^tournaments\/\d+\/rounds$/.test(s)) return s;
  if (/^tournaments\/\d+\/players\?page_size=(\d{1,3})&page=\d+$/.test(s)) {
    const n = Number(s.match(/page_size=(\d+)/)[1]);
    if (n < 1 || n > 100) return null;
    return s;
  }
  if (/^games\/\d+$/.test(s)) return s;
  if (/^players\/\d+\/full$/.test(s)) return s;
  return null;
}

function cacheKey(path) {
  let m;
  if ((m = /^tournaments\/(\d+)$/.exec(path))) return 't:' + m[1];
  if ((m = /^tournaments\/(\d+)\/rounds$/.exec(path))) return 'r:' + m[1];
  if ((m = /^tournaments\/(\d+)\/players\?page_size=\d+&page=(\d+)$/.exec(path))) return 'p:' + m[1] + ':' + m[2];
  if ((m = /^games\/(\d+)$/.exec(path))) return 'g:' + m[1];
  if ((m = /^players\/(\d+)\/full$/.exec(path))) return 'f:' + m[1];
  return null;
}

function ratingHistoryUrl(playerId) {
  return OGS_TERM + 'player/' + Number(playerId) + '/v5-rating-history?speed=overall&size=0';
}

function tournamentIdFromPath(path) {
  const m = /^tournaments\/(\d+)(?:\/|$)/.exec(path);
  return m ? Number(m[1]) : null;
}

function createLimiter(opts = {}) {
  const L = {
    capacity: opts.capacity || 40,
    tokens: opts.capacity || 40,
    rate: opts.rate || 1.6,
    baseRate: opts.rate || 1.6,
    last: Date.now(),
    concurrency: opts.concurrency || 5,
    active: 0,
    queue: [],
    pausedUntil: 0,
    timer: null,
    done: 0,
    failed: 0,
    throttled: 0,
    seq: 0
  };
  const inflight = new Map();

  function refill() {
    const t = Date.now();
    L.tokens = Math.min(L.capacity, L.tokens + (t - L.last) / 1000 * L.rate);
    L.last = t;
  }
  function schedulePump(ms) {
    if (L.timer) return;
    L.timer = setTimeout(() => { L.timer = null; pump(); }, Math.max(5, ms));
  }
  function pump() {
    while (L.active < L.concurrency && L.queue.length) {
      const now = Date.now();
      if (now < L.pausedUntil) { schedulePump(L.pausedUntil - now); return; }
      refill();
      if (L.tokens < 1) { schedulePump((1 - L.tokens) / L.rate * 1000); return; }
      let bi = 0;
      for (let i = 1; i < L.queue.length; i++) {
        const a = L.queue[i], b = L.queue[bi];
        if (a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq)) bi = i;
      }
      const item = L.queue.splice(bi, 1)[0];
      L.tokens -= 1;
      L.active++;
      run(item);
    }
  }

  // asText: the body is returned as a string (rating histories); otherwise it is parsed as JSON.
  async function fetchJson(url, timeout, asText) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(url, {
        signal: ctl.signal,
        headers: { Accept: asText ? 'text/plain, */*' : 'application/json', 'User-Agent': UA },
        redirect: 'manual'
      });
      // Refuse to follow a redirect off the OGS API (or, for text, the OGS termination API)
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location') || '';
        const abs = new URL(loc, url);
        if (!(abs.href.startsWith(OGS_API) || (asText && abs.href.startsWith(OGS_TERM)))) {
          const e = new Error('Refused redirect away from the OGS API');
          e.status = 502;
          throw e;
        }
        return fetchJson(abs.href, timeout, asText);
      }
      const text = await res.text();
      let body = null;
      if (asText) body = text;
      else if (text) { try { body = JSON.parse(text); } catch (e) { body = null; } }
      return { status: res.status, ok: res.ok, body };
    } finally { clearTimeout(timer); }
  }

  async function run(item) {
    try {
      let r;
      try { r = await fetchJson(item.url, item.timeout, item.text); }
      catch (e) {
        item.tries++;
        if (item.tries <= 2) { item.seq = ++L.seq; L.queue.push(item); return; }
        L.failed++;
        item.reject(Object.assign(new Error((e && e.name === 'AbortError' ? 'Timed out' : (e && e.message) || 'Network error') + ' loading ' + item.url), { status: e && e.status }));
        return;
      }
      if (r.status === 429) {
        L.throttled++;
        item.tries++;
        L.rate = Math.max(0.6, L.rate * 0.8);
        L.tokens = 0;
        L.pausedUntil = Date.now() + Math.min(30000, 3000 * Math.pow(1.6, item.tries));
        if (item.tries <= 8) { L.queue.push(item); return; }
        L.failed++;
        item.reject(Object.assign(new Error('OGS rate limit (HTTP 429) on ' + item.url), { status: 429 }));
        return;
      }
      if (!r.ok) {
        L.failed++;
        const err = new Error('HTTP ' + r.status + ' for ' + item.url);
        err.status = r.status;
        err.body = r.body;
        item.reject(err);
        return;
      }
      L.done++;
      L.rate = Math.min(L.baseRate, L.rate * 1.03);
      item.resolve(r.body);
    } finally {
      L.active--;
      pump();
    }
  }

  function enqueue(url, { priority = 5, timeout = 20000, text = false } = {}) {
    return new Promise((resolve, reject) => {
      L.queue.push({ url, priority, timeout, text, resolve, reject, tries: 0, seq: ++L.seq });
      pump();
    });
  }

  function fetchPath(path, opts = {}) {
    const norm = normalizeApiPath(path);
    if (!norm) {
      const e = new Error('Path is not allowed');
      e.status = 403;
      return Promise.reject(e);
    }
    const key = cacheKey(norm);
    const inflightKey = key || norm;
    if (inflight.has(inflightKey)) return inflight.get(inflightKey);
    const p = enqueue(OGS_API + norm, { priority: opts.priority, timeout: opts.timeout || (norm.endsWith('/rounds') ? 45000 : 20000) })
      .finally(() => inflight.delete(inflightKey));
    inflight.set(inflightKey, p);
    return p;
  }

  /* One player's whole rating history (TSV text), through the same polite queue as everything else.
     Only this one URL shape is ever requested: a numeric player id, speed=overall, size=0 (= all rows). */
  function fetchRatingHistory(playerId, opts = {}) {
    const id = Number(playerId);
    if (!Number.isInteger(id) || id <= 0) {
      const e = new Error('Bad player id'); e.status = 400; return Promise.reject(e);
    }
    const key = 'h:' + id;
    if (inflight.has(key)) return inflight.get(key);
    const p = enqueue(ratingHistoryUrl(id), { priority: opts.priority == null ? 7 : opts.priority, timeout: opts.timeout || 30000, text: true })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  function stats() {
    return {
      queued: L.queue.length,
      active: L.active,
      done: L.done,
      failed: L.failed,
      throttled: L.throttled,
      rate: L.rate,
      pausedUntil: L.pausedUntil,
      retryIn: Math.max(0, L.pausedUntil - Date.now())
    };
  }

  return { fetchPath, fetchRatingHistory, enqueue, stats, inflight };
}

module.exports = { normalizeApiPath, cacheKey, tournamentIdFromPath, createLimiter, ratingHistoryUrl, OGS_API, OGS_TERM };
