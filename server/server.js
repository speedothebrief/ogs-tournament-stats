'use strict';

const http = require('http');
const fs = require('fs');
const zlib = require('zlib');
const fsp = require('fs/promises');
const path = require('path');
const { createStore } = require('./store');
const { normalizeApiPath, createLimiter } = require('./ogs');
const { createCrawler } = require('./crawl');
const { createRatings } = require('./ratings');

const PORT = Number(process.env.PORT) > 0 ? Number(process.env.PORT) : 8787;
const DATA_DIR = process.env.DATA_DIR || '/data';
const STATIC_DIR = process.env.STATIC_DIR || guessStaticDir();
const CACHE_CAP = parseCap();

/* Refresh policy (1.4.0): open games / tournament status are re-fetched from OGS at most once per REFRESH_HOURS per tournament
   (default 24); inside that window everything is served from the cache. A manual "Refresh now" needs REFRESH_MIN_MINUTES (default 60)
   since the last refresh. See server/crawl.js. */
function positiveNumber(v, dflt) { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) && n > 0 ? n : dflt; }
const REFRESH_MS = positiveNumber(process.env.REFRESH_HOURS, 24) * 3600e3;
const REFRESH_MIN_MS = positiveNumber(process.env.REFRESH_MIN_MINUTES, 60) * 60e3;

function parseCap() {
  if (process.env.CACHE_CAP_BYTES && Number(process.env.CACHE_CAP_BYTES) > 0)
    return Number(process.env.CACHE_CAP_BYTES);
  if (process.env.CACHE_CAP_GB && Number(process.env.CACHE_CAP_GB) > 0)
    return Number(process.env.CACHE_CAP_GB) * 1024 * 1024 * 1024;
  return 10 * 1024 * 1024 * 1024;
}

function guessStaticDir() {
  const here = __dirname;
  if (fs.existsSync(path.join(here, 'ogs-tournament-stats.html'))) return here;
  if (fs.existsSync(path.join(here, 'public', 'ogs-tournament-stats.html'))) return path.join(here, 'public');
  if (fs.existsSync(path.join(here, '..', 'ogs-tournament-stats.html'))) return path.join(here, '..');
  return here;
}

const HTML_NAME = 'ogs-tournament-stats.html';

// Written by build.sh next to the HTML ({version, commit, built}); "unknown" when the server runs without a build.
const BUILD = (() => {
  const d = { version: 'unknown', commit: 'dev', built: null };
  try { Object.assign(d, JSON.parse(fs.readFileSync(path.join(STATIC_DIR, 'version.json'), 'utf8'))); } catch (e) {}
  return d;
})();

/* Optional mount prefix, e.g. /ogs-stats. The recommended Apache config
   strips the prefix (ProxyPass /ogs-stats/ http://127.0.0.1:8787/), so this
   stays empty. If a proxy forwards the full path, set BASE_PATH or send
   X-Forwarded-Prefix and the routes below still match. */
function normalizePrefix(p) {
  if (p == null || p === '') return '';
  let s = String(p).trim();
  if (!s || s === '/') return '';
  if (!s.startsWith('/')) s = '/' + s;
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  if (s.includes('..') || s.includes('//') || s.includes('\\')) return '';
  return s;
}
const BASE_PATH = normalizePrefix(process.env.BASE_PATH || '');

function prefixesFor(req) {
  const list = [];
  if (BASE_PATH) list.push(BASE_PATH);
  const raw = req && req.headers && req.headers['x-forwarded-prefix'];
  if (raw) {
    String(raw).split(',').forEach(part => {
      const p = normalizePrefix(part);
      if (p && !list.includes(p)) list.push(p);
    });
  }
  return list;
}
function routePath(pathname, req) {
  let p = pathname || '/';
  for (const pre of prefixesFor(req)) {
    if (p === pre) return '/';
    if (p.startsWith(pre + '/')) return p.slice(pre.length) || '/';
  }
  return p;
}

function log(...a) { console.log(new Date().toISOString(), ...a); }

// Records are kept for a day past their TTL so the refresh gate can serve them for the whole window (see store.pickEvictions)
const store = createStore(DATA_DIR, { cap: CACHE_CAP, staleGraceMs: REFRESH_MS + 24 * 3600e3 });
const limiter = createLimiter({ gameApi: process.env.OGS_GAME_API }); // games from termination-api (1.5.1); OGS_GAME_API=v1 for api/v1/games
const crawler = createCrawler({ store, limiter, dataDir: DATA_DIR, refreshMs: REFRESH_MS, minForceMs: REFRESH_MIN_MS });
const ratings = createRatings({ store, limiter, dataDir: DATA_DIR, log });

function send(res, status, body, headers) {
  const json = typeof body === 'string' ? body : JSON.stringify(body);
  const h = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, headers || {});
  const buf = Buffer.from(json);
  // Big JSON (the /games pages are ~1 MB each, ~100 MB for a 16k-game tournament) is gzipped when the browser accepts it:
  // it cuts the transfer ~8x and is done off the event loop.
  const ae = res.req && res.req.headers && String(res.req.headers['accept-encoding'] || '');
  if (buf.length > 16384 && ae && /\bgzip\b/.test(ae) && res.req.method !== 'HEAD') {
    h['Content-Encoding'] = 'gzip';
    h['Vary'] = 'Accept-Encoding';
    zlib.gzip(buf, { level: 3 }, (err, z) => {
      if (err || res.destroyed) { if (!res.headersSent && !res.destroyed) { delete h['Content-Encoding']; h['Content-Length'] = buf.length; res.writeHead(status, h); res.end(buf); } return; }
      h['Content-Length'] = z.length;
      res.writeHead(status, h);
      res.end(z);
    });
    return;
  }
  h['Content-Length'] = buf.length;
  res.writeHead(status, h);
  res.end(buf);
}

function sendText(res, status, body, type, headers) {
  const buf = Buffer.from(body);
  res.writeHead(status, Object.assign({
    'Content-Type': type || 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': buf.length,
    'X-Content-Type-Options': 'nosniff'
  }, headers || {}));
  res.end(buf);
}

function safeJoin(root, rel) {
  const t = path.normalize(path.join(root, rel));
  if (!t.startsWith(path.normalize(root + path.sep)) && t !== path.normalize(root)) return null;
  return t;
}

async function serveHtml(res) {
  const file = path.join(STATIC_DIR, HTML_NAME);
  try {
    const body = await fsp.readFile(file);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Content-Length': body.length,
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(body);
  } catch (e) {
    send(res, 500, { error: 'App HTML is missing on the server.' });
  }
}

async function handleApiV1(req, res, url, routed) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, { error: 'Only GET is allowed' });
    return;
  }
  const rawPath = (routed || url.pathname).replace(/^\/api\/v1\/?/, '') + (url.search || ''); // routed: without the BASE_PATH / X-Forwarded-Prefix mount (1.6.0 fix)
  const norm = normalizeApiPath(rawPath);
  if (!norm) {
    send(res, 403, { error: 'This path is not allowed.' });
    return;
  }
  // The page says which tournament it is working on (X-OGS-Tournament) so game / player requests, which carry no tournament id, obey its refresh gate too
  const hdr = req.headers['x-ogs-tournament'];
  try {
    const { data, cache } = await crawler.serve(norm, { tid: hdr && /^\d{1,10}$/.test(String(hdr)) ? Number(hdr) : null, priority: 2 });
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'X-OGS-Cache': cache });
      res.end();
      return;
    }
    send(res, 200, data, { 'X-OGS-Cache': cache });
  } catch (e) {
    const status = e && e.status ? e.status : 502;
    send(res, status, { error: e && e.message ? e.message : 'Upstream error' });
  }
}

async function handleStatus(req, res, tid) {
  try {
    const st = await crawler.getStatus(tid, { startIfNeeded: true });
    send(res, 200, st);
  } catch (e) {
    send(res, e.status || 500, { error: e.message || 'status error' });
  }
}

async function handleGames(req, res, tid, url) {
  try {
    const since = url.searchParams.get('since');
    const limit = url.searchParams.get('limit');
    const body = await crawler.listGames(tid, since, limit);
    send(res, 200, body);
  } catch (e) {
    send(res, e.status || 500, { error: e.message || 'games error' });
  }
}

async function handleRatingOne(req, res, tid, pid) {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Only GET is allowed' });
    send(res, 200, await ratings.one(tid, pid));
  } catch (e) {
    send(res, e.status || 500, { error: e.message || 'ratings error' });
  }
}

async function handleRatings(req, res, tid, what, url) {
  try {
    if (what === 'start') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST to start the rating-history crawl' });
      const job = await ratings.start(tid);
      return send(res, 202, await ratings.getStatus(job.tid));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Only GET is allowed' });
    if (what === 'status') return send(res, 200, await ratings.getStatus(tid));
    if (what === 'annulled') return send(res, 200, await ratings.annulledMarks(tid));
    send(res, 200, await ratings.list(tid, url.searchParams.get('since'), url.searchParams.get('limit')));
  } catch (e) {
    send(res, e.status || 500, { error: e.message || 'ratings error' });
  }
}

/* POST /api/tournaments/:id/refresh — "Refresh now". Needs the custom header (a cross-site form cannot send it) and respects the minimum interval. */
async function handleRefresh(req, res, tid) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST to refresh now' });
  if (req.headers['x-ogs-refresh'] !== '1') return send(res, 400, { error: 'Missing X-OGS-Refresh header' });
  try {
    const r = await crawler.forceRefresh(tid);
    send(res, r.started ? 202 : 200, Object.assign({ started: r.started, reason: r.reason || null }, r.status));
  } catch (e) {
    const headers = e.retryAfterMs ? { 'Retry-After': String(Math.ceil(e.retryAfterMs / 1000)) } : undefined;
    send(res, e.status || 500, { error: e.message || 'refresh error', refresh: e.refresh || null }, headers);
  }
}

function handleEvents(req, res, tid) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(': ok\n\n');
  const write = (event, data) => {
    if (event) res.write('event: ' + event + '\n');
    res.write('data: ' + JSON.stringify(data) + '\n\n');
  };
  crawler.getStatus(tid, { startIfNeeded: true }).then(st => {
    write('progress', st);
  }).catch(() => {});
  const unsub = crawler.subscribe(tid, write);
  const tick = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 15000);
  req.on('close', () => { clearInterval(tick); unsub(); });
}

function handleHealth(res) {
  const st = store.stats();
  const lim = limiter.stats();
  send(res, 200, {
    ok: true,
    service: 'ogs-tournament-stats',
    cacheCap: st.cap,
    cacheBytes: st.bytes,
    cacheCount: st.count,
    limiter: lim,
    refreshHours: REFRESH_MS / 3600e3,
    refreshMinMinutes: REFRESH_MIN_MS / 60e3,
    version: BUILD.version,
    commit: BUILD.commit,
    built: BUILD.built
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const host = req.headers.host || 'localhost';
    const url = new URL(req.url || '/', 'http://' + host);
    const p = routePath(url.pathname, req);

    if (p === '/api/health') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Only GET is allowed' });
      return handleHealth(res);
    }
    if (p.startsWith('/api/v1/')) return handleApiV1(req, res, url, p);

    const mStatus = p.match(/^\/api\/tournaments\/(\d+)\/status$/);
    if (mStatus) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Only GET is allowed' });
      return handleStatus(req, res, mStatus[1]);
    }
    const mRefresh = p.match(/^\/api\/tournaments\/(\d+)\/refresh$/);
    if (mRefresh) return handleRefresh(req, res, mRefresh[1]);
    const mEvents = p.match(/^\/api\/tournaments\/(\d+)\/events$/);
    if (mEvents) {
      if (req.method !== 'GET') return send(res, 405, { error: 'Only GET is allowed' });
      return handleEvents(req, res, mEvents[1]);
    }
    const mRatingOne = p.match(/^\/api\/tournaments\/(\d+)\/ratings\/player\/(\d+)$/);
    if (mRatingOne) return handleRatingOne(req, res, mRatingOne[1], mRatingOne[2]);
    const mRatings = p.match(/^\/api\/tournaments\/(\d+)\/ratings(?:\/(status|start|annulled))?$/);
    if (mRatings) return handleRatings(req, res, mRatings[1], mRatings[2] || 'list', url);
    const mGames = p.match(/^\/api\/tournaments\/(\d+)\/games$/);
    if (mGames) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Only GET is allowed' });
      return handleGames(req, res, mGames[1], url);
    }
    if (p.startsWith('/api/')) return send(res, 404, { error: 'Not found' });

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Only GET is allowed' });
    if (p === '/' || p === '/index.html' || p === '/' + HTML_NAME || p === '/' + HTML_NAME + '/') {
      return serveHtml(res);
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    log('request error', e && e.stack ? e.stack : e);
    if (!res.headersSent) send(res, 500, { error: 'Server error' });
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

async function main() {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await store.ready();
  const n = await crawler.resumeAll();
  const nr = await ratings.resumeAll();
  server.listen(PORT, '0.0.0.0', () => {
    const st = store.stats();
    log('listening on ' + PORT);
    log('data dir', DATA_DIR, 'cap', st.cap, 'objects', st.count, 'bytes', st.bytes);
    log('static dir', STATIC_DIR);
    if (BASE_PATH) log('base path', BASE_PATH);
    if (nr) log('resumed', nr, 'rating-history crawl' + (nr === 1 ? '' : 's'));
    if (n) log('resumed', n, 'tournament crawl' + (n === 1 ? '' : 's'));
  });
}

function shutdown(sig) {
  log('shutdown', sig);
  Promise.all([crawler.shutdown(), ratings.shutdown()]).finally(() => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

if (require.main === module) {
  main().catch(e => { console.error(e); process.exit(1); });
}

module.exports = { server, store, limiter, crawler, ratings, main, PORT, DATA_DIR, CACHE_CAP, REFRESH_MS, REFRESH_MIN_MS, BASE_PATH, normalizePrefix, routePath, prefixesFor };
