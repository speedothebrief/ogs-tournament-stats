'use strict';

const fsp = require('fs/promises');
const path = require('path');
const { EventEmitter } = require('events');
const { cacheKey, tournamentIdFromPath, isTermGame } = require('./ogs');

function intId(x) {
  const n = parseInt(x, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/* Refresh policy (1.4.0): open games (and the tournament's status, round tables and player list) are re-fetched from OGS at most once per
   REFRESH_HOURS (default 24) per tournament. A "cycle" is one such refresh; job.cycleStartedAt is set while one is open and job.refreshedAt
   is the time the last one completed. Both are kept in the crawl state file (data/crawls/<tid>.json) so they survive restarts. Inside the
   window every request is answered from the cache, however old the record is; a record that does not exist at all is still fetched
   (first visit, or evicted). Finished games are immutable: they are never re-fetched. */
const DEFAULT_REFRESH_MS = 24 * 3600e3;
const DEFAULT_MIN_FORCE_MS = 3600e3;

function publicStatus(job) {
  return {
    tid: job.tid,
    state: job.state,
    have: job.have,
    total: job.total,
    seq: job.cached.length,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    error: job.error || null
  };
}

function persistable(job) {
  return {
    tid: job.tid,
    state: job.state === 'running' ? 'running' : job.state,
    have: job.have,
    total: job.total,
    ids: job.ids,
    cached: job.cached,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    error: job.error || null,
    refreshedAt: job.refreshedAt == null ? null : job.refreshedAt,
    cycleStartedAt: job.cycleStartedAt == null ? null : job.cycleStartedAt,
    cycleForced: !!job.cycleForced
  };
}

/* job object from a saved state file. Files written before 1.4.0 have no refreshedAt: a finished crawl counts as refreshed when it finished. */
function jobFromSaved(tid, saved) {
  if (!saved || saved.tid !== tid) {
    return { tid, state: 'idle', have: 0, total: 0, ids: [], cached: [], startedAt: null, updatedAt: null, error: null, refreshedAt: null, cycleStartedAt: null, cycleForced: false, running: false, abort: false };
  }
  return {
    tid, state: saved.state || 'idle', have: saved.have || 0, total: saved.total || 0,
    ids: saved.ids || [], cached: saved.cached || [], startedAt: saved.startedAt || null,
    updatedAt: saved.updatedAt || null, error: saved.error || null,
    refreshedAt: saved.refreshedAt != null ? saved.refreshedAt : (saved.state === 'done' ? (saved.updatedAt || null) : null),
    cycleStartedAt: saved.cycleStartedAt != null ? saved.cycleStartedAt : null, cycleForced: !!saved.cycleForced,
    running: false, abort: false
  };
}

function createCrawler({ store, limiter, dataDir, refreshMs, minForceMs, now }) {
  const clock = typeof now === 'function' ? now : (typeof store.now === 'function' ? store.now : Date.now);
  refreshMs = Number(refreshMs) > 0 ? Number(refreshMs) : DEFAULT_REFRESH_MS;
  minForceMs = Number(minForceMs) >= 0 && minForceMs != null ? Number(minForceMs) : DEFAULT_MIN_FORCE_MS;
  const jobs = new Map();
  const hubs = new Map();
  const crawlDir = path.join(dataDir, 'crawls');

  function hub(tid) {
    let h = hubs.get(tid);
    if (!h) { h = new EventEmitter(); h.setMaxListeners(50); hubs.set(tid, h); }
    return h;
  }

  function refreshInfo(job) {
    const t = clock();
    const last = Math.max(job.refreshedAt || 0, job.cycleStartedAt || 0);
    return {
      windowMs: refreshMs,
      minForceMs,
      now: t,
      refreshedAt: job.refreshedAt == null ? null : job.refreshedAt,
      cycleStartedAt: job.cycleStartedAt == null ? null : job.cycleStartedAt,
      mode: job.cycleStartedAt != null ? 'refreshing' : 'cache',
      forced: !!job.cycleForced,
      nextAt: job.refreshedAt == null ? null : job.refreshedAt + refreshMs,
      forceAt: last ? last + minForceMs : null
    };
  }
  function pub(job) { return Object.assign(publicStatus(job), { refresh: refreshInfo(job) }); }

  function emit(job, event) {
    const payload = pub(job);
    hub(job.tid).emit('event', { event: event || 'progress', data: payload });
  }

  async function saveJob(job) {
    job.updatedAt = clock();
    const file = path.join(crawlDir, job.tid + '.json');
    const tmp = file + '.tmp.' + process.pid;
    const body = JSON.stringify(persistable(job));
    await fsp.writeFile(tmp, body);
    await fsp.rename(tmp, file);
  }

  async function loadJobFile(tid) {
    try {
      const raw = await fsp.readFile(path.join(crawlDir, tid + '.json'), 'utf8');
      return JSON.parse(raw);
    } catch (e) { return null; }
  }

  /* Must this record be fetched from OGS for this job? Missing: yes. Finished game (exp 0, immutable): never. During a refresh cycle: yes unless
     it was already stored in this cycle. Outside a cycle (the daily window is open): no, whatever its age. */
  function needsFetch(key, job) {
    const m = store.info(key);
    if (!m) return true;
    if (!m.exp) return false;
    if (job.cycleStartedAt == null) return false;
    return (m.ts || 0) < job.cycleStartedAt;
  }

  /* fetch + store, shared: the crawl and a browser asking for the same record at the same moment make one OGS request and one write.
     Games (1.5.1): a record stored from termination-api carries its ETag; re-checking it sends If-None-Match, and a 304 keeps the stored
     body (it is the same game state) with a new timestamp. Only a termination-shaped record ever has an ETag, so a 304 can never pair a
     new-shape ETag with an old api/v1 body; an api/v1 record (cached before 1.5.1) is simply replaced by a full fetch when it is due. */
  const fetching = new Map();
  function fetchAndStore(path, priority) {
    if (fetching.has(path)) return fetching.get(path);
    const key = cacheKey(path);
    const p = (async () => {
      const isGame = !!key && key.startsWith('g:');
      const meta = isGame ? store.info(key) : null;
      const etag = meta && meta.etag ? meta.etag : null;
      let r = await limiter.fetchPath(path, { priority, meta: isGame, etag });
      if (r && r.__ogsMeta && r.notModified) {
        const prev = await store.get(key, { peek: true });
        if (prev && isTermGame(prev.d)) { await store.put(key, prev.d, undefined, { etag: r.etag || etag }); return prev.d; }
        r = await limiter.fetchPath(path, { priority, meta: true }); // no usable stored body: ask again, unconditionally
      }
      const data = r && r.__ogsMeta ? r.body : r;
      const newEtag = r && r.__ogsMeta && r.etag && isTermGame(data) ? r.etag : null;
      if (key) await store.put(key, data, undefined, newEtag ? { etag: newEtag } : undefined);
      return data;
    })().finally(() => fetching.delete(path));
    fetching.set(path, p);
    return p;
  }

  async function getCached(path, priority, job) {
    const key = cacheKey(path);
    if (key && !needsFetch(key, job)) {
      const rec = await store.get(key, { peek: true });
      if (rec) return { data: rec.d, cache: 'HIT' };
    }
    return { data: await fetchAndStore(path, priority), cache: 'MISS' };
  }

  /* Paged player records from before 1.5.0, and no bulk record yet: while no refresh cycle is open, keep serving the pages. */
  function legacyPagesOnly(tid, job) {
    if (!tid || store.info('p:' + tid + ':0') || !store.info('p:' + tid + ':1')) return false;
    return !job || job.cycleStartedAt == null;
  }

  async function refreshJobCounts(job) {
    if (!job.ids || !job.ids.length) return;
    await store.ready();
    const cached = [];
    for (const gid of job.ids) {
      if (store.info('g:' + gid)) cached.push(gid);
    }
    job.cached = cached;
    job.have = cached.length;
    job.total = job.ids.length;
  }

  async function run(job) {
    job.state = 'running';
    job.error = null;
    if (!job.startedAt) job.startedAt = clock();
    job.updatedAt = clock();
    emit(job, 'progress');
    try {
      await saveJob(job); // the open refresh cycle (cycleStartedAt) is on disk before the first OGS request
      const tRes = await getCached('tournaments/' + job.tid, 0, job);
      const rRes = await getCached('tournaments/' + job.tid + '/rounds', 0, job);
      const rounds = rRes.data || [];
      const ids = [];
      for (const r of rounds) {
        for (const m of (r.matches || [])) {
          const gid = m.gameid || m.game_id;
          if (gid) ids.push(Number(gid));
        }
      }
      job.ids = ids;
      job.total = ids.length;
      await refreshJobCounts(job);
      if (job.cycleStartedAt != null) { // refresh cycle: games that will be fetched again are listed again (at the end) once they are
        job.cached = job.cached.filter(gid => !needsFetch('g:' + gid, job));
        job.have = job.cached.length;
      }
      await saveJob(job);
      emit(job, 'progress');

      // Player list so the next visitor's first paint is cached too: one bulk request (1.5.0); the paged list only if that fails.
      // Inside the daily window a tournament cached by an older version keeps its paged records (no OGS request just for the new shape).
      try {
        const bulkPath = 'tournaments/' + job.tid + '/players/all';
        let bulkOk = false;
        if (!legacyPagesOnly(job.tid, job)) {
          try { await getCached(bulkPath, 1, job); bulkOk = true; } catch (e) { bulkOk = false; }
        }
        if (!bulkOk) {
          const first = await getCached('tournaments/' + job.tid + '/players?page_size=100&page=1', 1, job);
          const count = first.data && first.data.count;
          const pages = count ? Math.ceil(count / 100) : 1;
          for (let p = 2; p <= pages; p++) {
            if (job.abort) break;
            await getCached('tournaments/' + job.tid + '/players?page_size=100&page=' + p, 1, job);
          }
        }
      } catch (e) {
        // The player list is helpful, not required for the game crawl
      }

      const haveSet = new Set(job.cached);
      let sinceSave = 0;
      for (const gid of job.ids) {
        if (job.abort) break;
        if (!needsFetch('g:' + gid, job)) {
          if (!haveSet.has(gid)) { haveSet.add(gid); job.cached.push(gid); }
          job.have = haveSet.size;
          continue;
        }
        await getCached('games/' + gid, 8, job);
        if (!haveSet.has(gid)) { haveSet.add(gid); job.cached.push(gid); }
        job.have = haveSet.size;
        sinceSave++;
        if (sinceSave >= 10) {
          sinceSave = 0;
          await saveJob(job);
          emit(job, 'progress');
        } else if (job.have % 5 === 0) {
          emit(job, 'progress');
        }
      }
      await refreshJobCounts(job);
      if (!job.abort) job.state = job.have >= job.total ? 'done' : 'running';
      if (job.state === 'done' && job.cycleStartedAt != null) { // the refresh cycle is complete: the daily window starts now
        job.refreshedAt = clock();
        job.cycleStartedAt = null;
        job.cycleForced = false;
      }
      await saveJob(job);
      emit(job, job.state === 'done' ? 'done' : 'progress');
    } catch (e) {
      job.state = 'error';
      job.error = (e && e.message) ? e.message : String(e);
      await saveJob(job).catch(() => {});
      emit(job, 'error');
    } finally {
      job.running = false;
    }
  }

  function start(job) {
    if (job.running) return job;
    job.running = true;
    job.abort = false;
    job.promise = run(job).finally(() => { job.running = false; });
    return job;
  }

  async function loadJob(tid) {
    let job = jobs.get(tid);
    if (!job) {
      job = jobFromSaved(tid, await loadJobFile(tid));
      // another caller may have loaded it while the file was being read
      if (jobs.has(tid)) return jobs.get(tid);
      jobs.set(tid, job);
    }
    return job;
  }

  function inWindow(job, t) {
    if (job.refreshedAt == null) return false;
    return Math.max(0, t - job.refreshedAt) < refreshMs;
  }
  function cycleOpen(job, t) {
    return job.cycleStartedAt != null && Math.max(0, t - job.cycleStartedAt) < refreshMs;
  }

  function beginCycle(job, t, forced) {
    job.cycleStartedAt = t;
    job.cycleForced = !!forced;
    job.state = 'running';
    job.error = null;
    start(job);
  }

  /* The one entry point of the refresh policy. Called when someone looks at a tournament (status, events, an API request for it).
       - a crawl is running: nothing to do
       - a refresh cycle is open (interrupted by a restart or an error, started less than a window ago): resume it
       - the last refresh is a window or more ago, or there never was one, or force: start a new refresh cycle
       - otherwise (inside the window): serve from cache; only games that are missing altogether are fetched (an unfinished crawl resumes)
     force skips the window; callers check minForceMs first (forceRefresh). */
  async function ensureCrawl(tid, { force = false } = {}) {
    tid = intId(tid);
    if (!tid) throw Object.assign(new Error('Invalid tournament id'), { status: 400 });
    const job = await loadJob(tid);
    if (job.running) return job;
    const t = clock();
    if (force) { beginCycle(job, t, true); return job; }
    if (cycleOpen(job, t)) { job.state = 'running'; start(job); return job; }
    if (job.cycleStartedAt != null) { job.cycleStartedAt = null; job.cycleForced = false; } // an abandoned old cycle
    if (!inWindow(job, t)) { beginCycle(job, t, false); return job; }
    // inside the window: cache only. Fetch nothing unless a game record is missing altogether.
    await refreshJobCounts(job);
    if (job.have >= job.total) {
      if (job.state !== 'done') { job.state = 'done'; await saveJob(job); }
      return job;
    }
    job.state = 'running';
    start(job);
    return job;
  }

  /* Manual "refresh now": allowed only when the last refresh (or the start of the open cycle) is at least minForceMs ago. */
  async function forceRefresh(tid) {
    tid = intId(tid);
    if (!tid) throw Object.assign(new Error('Invalid tournament id'), { status: 400 });
    const job = await loadJob(tid);
    if (job.running) return { started: false, reason: 'already refreshing', status: pub(job) };
    const t = clock();
    const last = Math.max(job.refreshedAt || 0, job.cycleStartedAt || 0);
    if (last && t - last < minForceMs) {
      const e = new Error('Refreshed recently. Refresh now is available again in ' + Math.ceil((last + minForceMs - t) / 60000) + ' min.');
      e.status = 429; e.retryAfterMs = last + minForceMs - t; e.refresh = refreshInfo(job);
      throw e;
    }
    await ensureCrawl(tid, { force: true });
    return { started: true, status: pub(job) };
  }

  /* What the API proxy should do for a request that belongs to tournament `tid`: { mode: 'cache' } = serve any stored record;
     { mode: 'refresh', since } = serve records stored since the cycle began (finished games always). Starts a cycle when one is due. */
  async function gate(tid) {
    tid = intId(tid);
    if (!tid) return null;
    const job = await loadJob(tid);
    const t = clock();
    if (job.cycleStartedAt == null && inWindow(job, t)) return { mode: 'cache' };
    if (!job.running) await ensureCrawl(tid); // due, or a cycle to resume
    return job.cycleStartedAt != null ? { mode: 'refresh', since: job.cycleStartedAt } : { mode: 'cache' };
  }

  function usable(meta, g) {
    if (!meta) return false;
    if (g) return !meta.exp || g.mode === 'cache' || (meta.ts || 0) >= g.since;
    return store.isFresh(meta);
  }

  /* One OGS API path for a browser. tid (from the path, or the X-OGS-Tournament header) selects the tournament's refresh gate. */
  async function serve(path, { tid, priority = 2 } = {}) {
    await store.ready();
    const key = cacheKey(path);
    const t = tournamentIdFromPath(path) || intId(tid);
    let g = null;
    if (t) { try { g = await gate(t); } catch (e) { g = null; } }
    if (key && /^p:\d+:0$/.test(key) && !store.info(key) && g && g.mode === 'cache' && legacyPagesOnly(t, null)) {
      // the whole-list request for a tournament whose player list is cached as pages (older version): the browser reads the pages
      throw Object.assign(new Error('Player list is cached as pages; use the paged list'), { status: 409, usePages: true });
    }
    if (key) {
      const m = store.info(key);
      if (usable(m, g)) {
        const rec = await store.get(key, { peek: true });
        if (rec) return { data: rec.d, cache: 'HIT' };
      }
    }
    return { data: await fetchAndStore(path, priority), cache: 'MISS' };
  }

  async function getStatus(tid, { startIfNeeded = true } = {}) {
    tid = intId(tid);
    if (!tid) throw Object.assign(new Error('Invalid tournament id'), { status: 400 });
    if (startIfNeeded) return pub(await ensureCrawl(tid));
    const job = jobs.get(tid) || await (async () => {
      const saved = await loadJobFile(tid);
      if (!saved) return null;
      return loadJob(tid);
    })();
    return job ? pub(job) : { tid, state: 'idle', have: 0, total: 0, seq: 0, startedAt: null, updatedAt: null, error: null, refresh: null };
  }

  async function listGames(tid, since, limit) {
    tid = intId(tid);
    const job = jobs.get(tid);
    const ids = job && job.ids && job.ids.length
      ? job.ids
      : (job && job.cached) || [];
    // Prefer the order they were cached so `since` is a stable cursor
    const order = (job && job.cached && job.cached.length) ? job.cached : ids;
    const s = Math.max(0, Number(since) || 0);
    const lim = Math.min(200, Math.max(1, Number(limit) || 100));
    const slice = order.slice(s, s + lim);
    const games = [];
    for (const gid of slice) {
      const rec = await store.get('g:' + gid, { peek: true });
      if (rec && rec.d) games.push(rec.d);
    }
    return {
      tid,
      since: s,
      next: s + slice.length,
      seq: order.length,
      have: job ? job.have : order.length,
      total: job ? job.total : order.length,
      state: job ? job.state : 'idle',
      games
    };
  }

  function subscribe(tid, write) {
    tid = intId(tid);
    const h = hub(tid);
    const onEvent = ev => {
      try { write(ev.event, ev.data); } catch (e) {}
    };
    h.on('event', onEvent);
    return () => h.off('event', onEvent);
  }

  async function resumeAll() {
    let names = [];
    try { names = await fsp.readdir(crawlDir); } catch (e) { return 0; }
    let n = 0;
    const t = clock();
    for (const name of names) {
      if (!name.endsWith('.json') || name.includes('.tmp.')) continue;
      const tid = intId(name.replace(/\.json$/, ''));
      if (!tid) continue;
      const saved = await loadJobFile(tid);
      if (!saved) continue;
      const job = await loadJob(tid);
      await refreshJobCounts(job);
      const incomplete = !!(job.ids && job.ids.length && job.have < job.total); // game records missing altogether (never fetched, or evicted)
      // Resume what was in progress: an open refresh cycle, a first crawl that never finished, or (inside the window) missing games.
      // A tournament whose daily window has passed is NOT refreshed here: the next visit does that.
      if (cycleOpen(job, t) || (job.refreshedAt == null && (job.state === 'running' || incomplete)) || (inWindow(job, t) && incomplete)) {
        await ensureCrawl(tid);
        n++;
      }
    }
    return n;
  }

  function maybeStartFromPath(path) {
    const tid = tournamentIdFromPath(path);
    if (tid) ensureCrawl(tid).catch(() => {});
    return tid;
  }

  async function shutdown() {
    for (const job of jobs.values()) {
      job.abort = true;
      try { await saveJob(job); } catch (e) {}
    }
  }

  function getJob(tid) { return jobs.get(intId(tid)); }

  return { ensureCrawl, forceRefresh, gate, serve, getStatus, listGames, subscribe, resumeAll, maybeStartFromPath, shutdown, publicStatus, getJob, getCached, refreshInfo, config: { refreshMs, minForceMs } };
}

module.exports = { createCrawler, publicStatus: publicStatus };
