'use strict';

/* Rating histories of a tournament's players (added in 1.3.0).

   Source: OGS serves a player's whole rating history as tab-separated text,
     https://online-go.com/termination-api/player/<id>/v5-rating-history?speed=overall&size=0
   one row per rated game (newest first) with the rating AFTER that game. We keep a compact, oldest-first copy
   under the store key  h:<playerId>  — a new key letter that nothing else uses, so older cache files are untouched:

     { v: 1, id, speed: 'overall', f: <fetched ms>, n: <rows>,
       rows: [[ended(unix s), rating, deviation, opponentRating, outcome, handicap], ...] }

   outcome: 1 won, 0 lost, -1 = the account's "initial rating" row (no game). Annulled games are dropped.
   opponentRating is the opponent's rating at that game (0 when unknown). */

const fsp = require('fs/promises');
const path = require('path');

function intId(x) { const n = parseInt(x, 10); return Number.isFinite(n) && n > 0 ? n : null; }
const r1 = x => Math.round(x * 10) / 10;
const r2 = x => Math.round(x * 100) / 100;

/* TSV text → { rows, ids, annulled, skipped }. Throws when the text does not look like a rating history at all.
   rows: [ended, rating, deviation, opponent_rating, outcome, handicap] of the rated games, oldest first; ids: the game id of each row
   (same order; 0 when the column is missing); annulled: game ids of rows marked annulled (left out of rows). In practice OGS does not
   list annulled games in this history at all (the `annulled` column was 0 on every row of every history checked, and annulled
   tournament games were simply absent), so "a finished game missing from a history that covers its end time" is what marks a game
   as annulled (see annulledMarks); a row with the column set is honored too, should OGS ever send one. */
function parseHistoryTsv(text) {
  if (typeof text !== 'string') throw new Error('Rating history is not text');
  const lines = text.split(/\r?\n/);
  let hi = 0;
  while (hi < lines.length && !lines[hi].trim()) hi++;
  if (hi >= lines.length) return { rows: [], ids: [], annulled: [], skipped: 0 }; // empty body: a player with no rated games
  const head = lines[hi].split('\t').map(s => s.trim());
  const col = name => head.indexOf(name);
  const cE = col('ended'), cR = col('rating'), cD = col('deviation');
  if (cE < 0 || cR < 0 || cD < 0) throw new Error('Unexpected rating-history format (missing ended/rating/deviation columns)');
  const cG = col('game_id'), cH = col('handicap'), cOR = col('opponent_rating'), cO = col('outcome'), cA = col('annulled');
  const out = [], annulled = [];
  let skipped = 0;
  for (let i = hi + 1; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln) continue;
    const f = ln.split('\t');
    const ended = Number(f[cE]), rating = Number(f[cR]), dev = Number(f[cD]);
    if (!Number.isFinite(ended) || !Number.isFinite(rating) || !Number.isFinite(dev) || ended <= 0) { skipped++; continue; }
    const g = cG >= 0 ? Number(f[cG]) || 0 : 0;
    if (cA >= 0 && f[cA] && f[cA] !== '0') { if (g) annulled.push(g); continue; } // annulled game
    const opp = cOR >= 0 ? Number(f[cOR]) : 0;
    const outcome = cO >= 0 && f[cO] !== '' ? Number(f[cO]) : 0;
    const hc = cH >= 0 ? Number(f[cH]) : 0;
    out.push({ g, row: [Math.round(ended), r2(rating), r1(dev), Number.isFinite(opp) ? Math.round(opp) : 0, Number.isFinite(outcome) ? outcome : 0, Number.isFinite(hc) ? hc : 0] });
  }
  out.sort((a, b) => a.row[0] - b.row[0] || a.g - b.g);
  return { rows: out.map(o => o.row), ids: out.map(o => o.g), annulled, skipped };
}

/* The stored history (h:<id>). v2 (1.5.2) adds `g` (game id per row) and `a` (game ids OGS marked annulled); v1 records (no `g`) still
   work for everything except the annulled marker and are replaced when they go stale. */
function compactHistory(pid, text, now = Date.now()) {
  const { rows, ids, annulled } = parseHistoryTsv(text);
  return { v: 2, id: pid, speed: 'overall', f: now, n: rows.length, rows, g: ids, a: annulled };
}

/* A history that has this many rows may have been cut short by OGS (not observed; a 999-row history matched the player's full count of
   998 rated games plus one), so for such a history only games at or after its oldest row count as covered. */
const HISTORY_MAYBE_CAPPED = 1000;
/* A game is only judged against a history fetched at least this long after the game ended (time for OGS to rate it). */
const MARK_SLACK_SEC = 3600;

function createRatings({ store, limiter, dataDir, workers = 4, saveEvery = 20, maxPlayers = 20000, log = () => {} }) {
  const dir = path.join(dataDir, 'ratings');
  const jobs = new Map();

  function pub(job) {
    return {
      tid: job.tid, state: job.state, total: job.ids.length, have: job.have, failed: job.failed.length,
      seq: job.order.length, startedAt: job.startedAt, updatedAt: job.updatedAt, error: job.error || null
    };
  }
  async function saveJob(job) {
    job.updatedAt = Date.now();
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, job.tid + '.json');
    const tmp = file + '.tmp.' + process.pid;
    await fsp.writeFile(tmp, JSON.stringify({ tid: job.tid, state: job.state, ids: job.ids, order: job.order, failed: job.failed, startedAt: job.startedAt, updatedAt: job.updatedAt, error: job.error || null }));
    await fsp.rename(tmp, file);
  }
  async function loadJobFile(tid) {
    try { return JSON.parse(await fsp.readFile(path.join(dir, tid + '.json'), 'utf8')); } catch (e) { return null; }
  }

  /* player ids of the tournament, from the cached player list (fetched if missing): the bulk list (p:<tid>:0, 1.5.0) when there is one
     or it can be fetched, else the pages, in the players list's own order */
  async function listPlayerIds(tid, cachedOnly = false) {
    const bulkKey = 'p:' + tid + ':0';
    let bulk = null;
    if (await store.has(bulkKey)) { const rec = await store.get(bulkKey, { peek: true }); if (rec && rec.d) bulk = rec.d; }
    else if (cachedOnly) { /* no OGS request */ }
    else if (!(await store.has('p:' + tid + ':1'))) {
      try { bulk = await limiter.fetchPath('tournaments/' + tid + '/players/all', { priority: 1 }); await store.put(bulkKey, bulk); } catch (e) { bulk = null; }
    }
    if (bulk && typeof bulk === 'object' && !Array.isArray(bulk)) {
      const ids = Object.values(bulk).filter(v => v && intId(v.id)).sort((a, b) => (Number(b.points) || 0) - (Number(a.points) || 0) || intId(a.id) - intId(b.id)).map(v => intId(v.id)); // the pages' order: points first
      if (ids.length) return ids.slice(0, maxPlayers);
    }
    const get = async (page) => {
      const key = 'p:' + tid + ':' + page;
      if (await store.has(key)) { const rec = await store.get(key, { peek: true }); if (rec && rec.d) return rec.d; } // any age: the player list is refreshed by the tournament's daily cycle
      if (cachedOnly) return null;
      const d = await limiter.fetchPath('tournaments/' + tid + '/players?page_size=100&page=' + page, { priority: 1 });
      await store.put(key, d);
      return d;
    };
    const first = await get(1);
    if (!first) return [];
    const pages = Math.min(Math.ceil((first && first.count || 0) / 100) || 1, Math.ceil(maxPlayers / 100));
    const ids = [], seen = new Set();
    const take = d => { for (const r of (d && d.results) || []) { const id = r && r.player && intId(r.player.id); if (id && !seen.has(id)) { seen.add(id); ids.push(id); } } };
    take(first);
    for (let p = 2; p <= pages; p++) { const d = await get(p); if (!d && cachedOnly) continue; take(d); }
    return ids;
  }

  async function freshOrder(job) { // ids that have a fresh history, keeping the saved completion order first
    const have = new Set();
    for (const id of job.ids) if (await store.hasFresh('h:' + id)) have.add(id);
    const order = job.order.filter(id => have.has(id));
    const inOrder = new Set(order);
    for (const id of job.ids) if (have.has(id) && !inOrder.has(id)) order.push(id);
    job.order = order; job.have = order.length;
  }

  /* One history fetch per player at a time: the full crawl and a single-player request (the Player view) share it, so a player is never asked twice. */
  const inflight = new Map();
  function fetchHistory(id, priority) {
    let p = inflight.get(id);
    if (p) return p;
    p = (async () => {
      let text;
      try { text = await limiter.fetchRatingHistory(id, { priority }); }
      catch (e) {
        if (e && e.status === 404) text = ''; // unknown player / no history: store an empty one so it is not asked again
        else throw e;
      }
      const d = compactHistory(id, text);
      await store.put('h:' + id, d);
      markCache.clear(); // the annulled markers can change
      return d;
    })().finally(() => inflight.delete(id));
    inflight.set(id, p);
    return p;
  }
  function fetchOne(job, id) { return fetchHistory(id, 7); }

  async function run(job) {
    job.state = 'running'; job.error = null;
    if (!job.startedAt) job.startedAt = Date.now();
    try {
      if (!job.ids.length) { job.ids = await listPlayerIds(job.tid); }
      await freshOrder(job);
      await saveJob(job);
      for (let pass = 0; pass < 2 && !job.abort; pass++) {
        const todo = [];
        for (const id of job.ids) if (!(await store.hasFresh('h:' + id))) todo.push(id);
        if (!todo.length) break;
        job.failed = [];
        let next = 0, sinceSave = 0;
        const worker = async () => {
          while (!job.abort) {
            const i = next++; if (i >= todo.length) return;
            const id = todo[i];
            try {
              await fetchOne(job, id);
              job.order.push(id); job.have = job.order.length;
              if (++sinceSave >= saveEvery) { sinceSave = 0; await saveJob(job); }
            } catch (e) {
              job.failed.push(id);
              log('rating history failed', id, e && e.message);
            }
          }
        };
        await Promise.all(Array.from({ length: workers }, worker));
        if (!job.failed.length) break; // else one more pass for the failures
      }
      await freshOrder(job);
      if (!job.abort) job.state = job.have >= job.ids.length ? 'done' : 'partial';
      if (job.state === 'done') job.failed = [];
      await saveJob(job);
    } catch (e) {
      job.state = 'error'; job.error = (e && e.message) || String(e);
      await saveJob(job).catch(() => {});
    } finally { job.running = false; }
  }

  async function getJob(tid) {
    let job = jobs.get(tid);
    if (job) return job;
    const s = await loadJobFile(tid);
    job = { tid, state: (s && s.state) || 'idle', ids: (s && s.ids) || [], order: (s && s.order) || [], failed: (s && s.failed) || [], have: 0,
      startedAt: (s && s.startedAt) || null, updatedAt: (s && s.updatedAt) || null, error: (s && s.error) || null, running: false, abort: false };
    jobs.set(tid, job);
    if (job.ids.length) await freshOrder(job);
    // A job that was running when the server stopped is not running now: report it as paused until it is resumed.
    if (job.state === 'running') job.state = 'paused';
    return job;
  }

  /* Start (or resume) the crawl for a tournament. Idempotent while running. */
  async function start(tid) {
    tid = intId(tid);
    if (!tid) throw Object.assign(new Error('Invalid tournament id'), { status: 400 });
    const job = await getJob(tid);
    if (job.running) return job;
    job.running = true; job.abort = false;
    job.state = 'running';
    job.promise = run(job);
    return job;
  }

  async function getStatus(tid) {
    tid = intId(tid);
    if (!tid) throw Object.assign(new Error('Invalid tournament id'), { status: 400 });
    const job = await getJob(tid);
    if (!job.running && job.ids.length && job.state !== 'error') { await freshOrder(job); }
    return pub(job);
  }

  /* A page of histories in completion order; `since` is a cursor into that order (same idea as the games list). */
  async function list(tid, since, limit) {
    tid = intId(tid);
    if (!tid) throw Object.assign(new Error('Invalid tournament id'), { status: 400 });
    const job = await getJob(tid);
    const s = Math.max(0, Number(since) || 0);
    const lim = Math.min(500, Math.max(1, Number(limit) || 250));
    const slice = job.order.slice(s, s + lim);
    const items = [];
    for (const id of slice) {
      const rec = await store.get('h:' + id, { peek: true });
      if (rec && rec.d && Array.isArray(rec.d.rows)) items.push({ id, f: rec.d.f, rows: rec.d.rows });
    }
    return { tid, since: s, next: s + slice.length, seq: job.order.length, total: job.ids.length, state: job.state, items };
  }

  /* ---- one player's history, on demand (v1.4.3: the Player view) ----
     Works with or without a full crawl. Only players of this tournament are served (the id list comes from the crawl job if there is one,
     else from the cached player pages), so this is not an open proxy for OGS rating histories. A cached fresh history is returned
     without any OGS request; otherwise it is fetched at the front of the shared queue (priority 0; the crawl uses 7). */
  const memberSets = new Map();
  async function isMember(tid, pid) {
    const job = await getJob(tid);
    if (job.ids.length) return job.ids.includes(pid);
    let m = memberSets.get(tid);
    if (!m) { m = new Set(await listPlayerIds(tid)); memberSets.set(tid, m); setTimeout(() => memberSets.delete(tid), 10 * 60e3).unref(); }
    return m.has(pid);
  }
  async function one(tid, pid) {
    tid = intId(tid); pid = intId(pid);
    if (!tid || !pid) throw Object.assign(new Error('Invalid tournament or player id'), { status: 400 });
    if (!(await isMember(tid, pid))) throw Object.assign(new Error('That player is not in this tournament'), { status: 404 });
    let rec = (await store.hasFresh('h:' + pid)) ? await store.get('h:' + pid, { peek: true }) : null;
    let d = rec && rec.d && Array.isArray(rec.d.rows) ? rec.d : null, cached = !!d;
    if (!d) {
      try { d = await fetchHistory(pid, 0); }
      catch (e) { throw Object.assign(new Error('Could not fetch the rating history: ' + ((e && e.message) || e)), { status: 502 }); }
    }
    return { tid, id: pid, f: d.f, n: d.rows.length, rows: d.rows, cached };
  }

  /* ---- per-game annulled markers (1.5.2) ----
     From the cached histories only (never an OGS request): which of the tournament's games appear as rated in some player's history
     (`rated`), and, for every player whose history carries game ids, the time span it covers (`cov`: [player id, fetched sec, from sec]).
     The client decides per game: rated → not annulled; finished, absent, and inside a covering history of either player → annulled;
     otherwise no marker. Results are kept for a minute. */
  const markCache = new Map();
  async function annulledMarks(tid) {
    tid = intId(tid);
    if (!tid) throw Object.assign(new Error('Invalid tournament id'), { status: 400 });
    const hit = markCache.get(tid);
    if (hit && Date.now() - hit.at < 60e3) return hit.res;
    const gids = new Set();
    if (await store.has('r:' + tid)) {
      const rec = await store.get('r:' + tid, { peek: true });
      for (const r of (rec && Array.isArray(rec.d) ? rec.d : [])) for (const m of (r.matches || [])) { const g = Number(m.gameid || m.game_id); if (g) gids.add(g); }
    }
    const job = await getJob(tid);
    const pids = job.ids.length ? job.ids : await listPlayerIds(tid, true);
    const rated = new Set(), ann = new Set(), cov = [];
    let withIds = 0, old = 0, none = 0;
    for (const pid of pids) {
      const rec = (await store.has('h:' + pid)) ? await store.get('h:' + pid, { peek: true }) : null;
      const d = rec && rec.d;
      if (!d || !Array.isArray(d.rows)) { none++; continue; }
      if (!Array.isArray(d.g) || d.g.length !== d.rows.length) { old++; continue; }
      withIds++;
      for (const g of d.g) if (gids.has(g)) rated.add(g);
      for (const g of (d.a || [])) if (gids.has(g)) ann.add(g);
      const from = d.rows.length >= HISTORY_MAYBE_CAPPED ? d.rows[0][0] : 0;
      cov.push([pid, Math.floor((d.f || 0) / 1000) - MARK_SLACK_SEC, from]);
    }
    const res = { tid, at: Date.now(), games: gids.size, players: { total: pids.length, withIds, old, none },
      rated: [...rated].sort((a, b) => a - b), annulled: [...ann].sort((a, b) => a - b), cov };
    markCache.set(tid, { at: Date.now(), res });
    return res;
  }

  async function resumeAll() {
    let names = [];
    try { names = await fsp.readdir(dir); } catch (e) { return 0; }
    let n = 0;
    for (const name of names) {
      if (!name.endsWith('.json') || name.includes('.tmp.')) continue;
      const tid = intId(name.replace(/\.json$/, '')); if (!tid) continue;
      const saved = await loadJobFile(tid);
      if (saved && saved.state === 'running') { await start(tid); n++; }
    }
    return n;
  }

  async function shutdown() {
    const ps = [];
    for (const job of jobs.values()) { job.abort = true; if (job.promise) ps.push(job.promise.catch(() => {})); }
    await Promise.race([Promise.all(ps), new Promise(r => setTimeout(r, 2000))]);
  }

  return { start, getStatus, list, one, annulledMarks, resumeAll, shutdown, getJob };
}

module.exports = { createRatings, parseHistoryTsv, compactHistory, HISTORY_MAYBE_CAPPED, MARK_SLACK_SEC };
