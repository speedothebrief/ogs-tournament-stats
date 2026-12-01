'use strict';

const fsp = require('fs/promises');
const path = require('path');
const { EventEmitter } = require('events');
const { cacheKey, tournamentIdFromPath } = require('./ogs');

function intId(x) {
  const n = parseInt(x, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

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
    error: job.error || null
  };
}

function createCrawler({ store, limiter, dataDir }) {
  const jobs = new Map();
  const hubs = new Map();
  const crawlDir = path.join(dataDir, 'crawls');

  function hub(tid) {
    let h = hubs.get(tid);
    if (!h) { h = new EventEmitter(); h.setMaxListeners(50); hubs.set(tid, h); }
    return h;
  }

  function emit(job, event) {
    const payload = publicStatus(job);
    hub(job.tid).emit('event', { event: event || 'progress', data: payload });
  }

  async function saveJob(job) {
    job.updatedAt = Date.now();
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

  async function getCached(path, priority) {
    const key = cacheKey(path);
    if (key && await store.hasFresh(key)) {
      const rec = await store.get(key, { peek: true });
      if (rec) return { data: rec.d, cache: 'HIT' };
    }
    const data = await limiter.fetchPath(path, { priority });
    if (key) await store.put(key, data);
    return { data, cache: 'MISS' };
  }

  async function refreshJobCounts(job) {
    if (!job.ids || !job.ids.length) return;
    const cached = [];
    for (const gid of job.ids) {
      if (await store.hasFresh('g:' + gid)) cached.push(gid);
    }
    job.cached = cached;
    job.have = cached.length;
    job.total = job.ids.length;
  }

  async function run(job) {
    job.state = 'running';
    job.error = null;
    if (!job.startedAt) job.startedAt = Date.now();
    job.updatedAt = Date.now();
    emit(job, 'progress');
    try {
      const tRes = await getCached('tournaments/' + job.tid, 0);
      const rRes = await getCached('tournaments/' + job.tid + '/rounds', 0);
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
      await saveJob(job);
      emit(job, 'progress');

      // Player list (small) so the next visitor's first paint is cached too
      try {
        const first = await getCached('tournaments/' + job.tid + '/players?page_size=100&page=1', 1);
        const count = first.data && first.data.count;
        const pages = count ? Math.ceil(count / 100) : 1;
        for (let p = 2; p <= pages; p++) {
          if (job.abort) break;
          await getCached('tournaments/' + job.tid + '/players?page_size=100&page=' + p, 1);
        }
      } catch (e) {
        // Player pages are helpful, not required for the game crawl
      }

      const haveSet = new Set(job.cached);
      let sinceSave = 0;
      for (const gid of job.ids) {
        if (job.abort) break;
        if (await store.hasFresh('g:' + gid)) {
          if (!haveSet.has(gid)) { haveSet.add(gid); job.cached.push(gid); }
          job.have = haveSet.size;
          continue;
        }
        await getCached('games/' + gid, 8);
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
      if (!job.abort) job.state = (job.have >= job.total && job.total > 0) ? 'done' : 'running';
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

  async function ensureCrawl(tid) {
    tid = intId(tid);
    if (!tid) throw Object.assign(new Error('Invalid tournament id'), { status: 400 });
    let job = jobs.get(tid);
    if (!job) {
      const saved = await loadJobFile(tid);
      job = saved && saved.tid === tid
        ? {
            tid, state: saved.state || 'idle', have: saved.have || 0, total: saved.total || 0,
            ids: saved.ids || [], cached: saved.cached || [], startedAt: saved.startedAt || null,
            updatedAt: saved.updatedAt || null, error: saved.error || null, running: false, abort: false
          }
        : {
            tid, state: 'idle', have: 0, total: 0, ids: [], cached: [],
            startedAt: null, updatedAt: null, error: null, running: false, abort: false
          };
      jobs.set(tid, job);
    }
    if (job.state === 'done') {
      await refreshJobCounts(job);
      if (job.have >= job.total && job.total > 0) {
        await saveJob(job);
        return job;
      }
      job.state = 'running';
    }
    if (job.state === 'error' || job.state === 'idle') job.state = 'running';
    start(job);
    return job;
  }

  async function getStatus(tid, { startIfNeeded = true } = {}) {
    tid = intId(tid);
    if (!tid) throw Object.assign(new Error('Invalid tournament id'), { status: 400 });
    if (startIfNeeded) return publicStatus(await ensureCrawl(tid));
    const job = jobs.get(tid) || await (async () => {
      const saved = await loadJobFile(tid);
      if (!saved) return null;
      const job = { ...saved, running: false, abort: false };
      jobs.set(tid, job);
      return job;
    })();
    return job ? publicStatus(job) : { tid, state: 'idle', have: 0, total: 0, seq: 0, startedAt: null, updatedAt: null, error: null };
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
    for (const name of names) {
      if (!name.endsWith('.json') || name.includes('.tmp.')) continue;
      const tid = intId(name.replace(/\.json$/, ''));
      if (!tid) continue;
      const saved = await loadJobFile(tid);
      if (!saved) continue;
      if (saved.state === 'running' || (saved.state !== 'done' && saved.ids && saved.ids.length && (saved.have || 0) < (saved.total || 0))) {
        await ensureCrawl(tid);
        n++;
      } else {
        jobs.set(tid, { ...saved, running: false, abort: false });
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

  return { ensureCrawl, getStatus, listGames, subscribe, resumeAll, maybeStartFromPath, shutdown, publicStatus, getJob, getCached };
}

module.exports = { createCrawler, publicStatus: publicStatus };
