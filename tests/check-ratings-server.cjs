// Server-side checks with a mocked OGS: crawl, failures, 404, resume without re-fetching, cursor paging, HTTP routes (no network).
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), zlib = require('zlib');
let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-'));
const HEAD = 'ended\tgame_id\tplayed_black\thandicap\trating\tdeviation\tvolatility\topponent_id\topponent_rating\topponent_deviation\toutcome\textra\tannulled\tresult\n';
const tsv = id => HEAD + `${1600000000 + id}\t${id}\t1\t0\t${1500 + id}.5\t80\t0.06\t5\t1400\t70\t1\tnull\t0\tResignation\n1590000000\t0\t0\t0\t1450\t350\t0.06\t0\t0\t0\t-1\t{"special":"initial rating"}\t0\t\n`;
const N = 230, IDS = Array.from({ length: N }, (_, i) => 1000 + i);
const page = p => ({ count: N, next: null, results: IDS.slice((p - 1) * 100, p * 100).map(id => ({ player: { id, username: 'u' + id }, points: '0' })) });

(async () => {
  const { createStore } = require('../server/store');
  const { createRatings } = require('../server/ratings');
  function mkLimiter(opts = {}) {
    const calls = { hist: new Map(), pages: 0 };
    return {
      calls,
      async fetchPath(p) {
        if (/\/players\/all$/.test(p)) { // 1.5.0: the bulk list; opts.bulk = serve it, else it fails like an unreachable endpoint
          calls.bulk = (calls.bulk || 0) + 1;
          if (!opts.bulk) throw Object.assign(new Error('HTTP 404'), { status: 404 });
          const o = {}; IDS.forEach((id, i) => { o[id] = { id, username: 'u' + id, points: i % 7, rank: 0, disqualified: 0, resigned: 0, eliminated: 0 }; }); return o;
        }
        calls.pages++; const m = /page=(\d+)/.exec(p); return page(Number(m[1]));
      },
      async fetchRatingHistory(id, o) {
        calls.hist.set(id, (calls.hist.get(id) || 0) + 1); (calls.prio = calls.prio || new Map()).set(id, o && o.priority);
        if (opts.delay) await sleep(opts.delay);
        if (id === 1007) throw Object.assign(new Error('HTTP 500'), { status: 500 });
        if (id === 1009) throw Object.assign(new Error('HTTP 404'), { status: 404 });
        if (id === 1011 && calls.hist.get(id) === 1) throw Object.assign(new Error('HTTP 502'), { status: 502 });
        return tsv(id);
      }
    };
  }
  const waitFor = async (f, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { const r = await f(); if (r) return r; await sleep(20); } throw new Error('timeout'); };

  // 1. full crawl: a hard failure (500) stays failed after the second pass, a transient one (502) is retried, a 404 becomes an empty history
  {
    const dir = path.join(tmp, 'a'); const store = createStore(dir); await store.ready();
    const lim = mkLimiter(); const R = createRatings({ store, limiter: lim, dataDir: dir, workers: 4, saveEvery: 5 });
    await R.start(59567);
    const st = await waitFor(async () => { const s = await R.getStatus(59567); return s.state !== 'running' ? s : null; });
    ok(st.state === 'partial' && st.total === N && st.have === N - 1 && st.failed === 1, 'partial with 1 failed: ' + JSON.stringify(st));
    ok(lim.calls.hist.get(1011) === 2, 'transient failure retried once'); ok(lim.calls.hist.get(1007) === 2, 'hard failure tried twice (pass 2) then reported');
    ok(lim.calls.hist.get(1009) === 1, '404 not retried'); ok(lim.calls.pages === 3, 'player pages fetched once each (' + lim.calls.pages + ')');
    const rec = await store.get('h:1009', { peek: true }); ok(rec && rec.d.n === 0 && rec.d.rows.length === 0, '404 stored as an empty history');
    const rec2 = await store.get('h:1000', { peek: true }); ok(rec2.d.v === 2 && rec2.d.g.join() === '0,1000' && rec2.d.rows.length === 2 && rec2.d.rows[0][4] === -1 && rec2.d.rows[1][1] === 2500.5, 'compact record');
    // paging by cursor
    let since = 0, seen = new Set(), pages = 0;
    for (;;) { const j = await R.list(59567, since, 100); pages++; j.items.forEach(i => seen.add(i.id)); since = j.next; if (since >= j.seq) break; }
    ok(seen.size === N - 1 && pages === 3, 'cursor paging returned every cached history once: ' + seen.size);
    // start again: only the failed one is re-asked (it is still failing)
    const before = new Map(lim.calls.hist);
    await R.start(59567); await waitFor(async () => (await R.getStatus(59567)).state !== 'running');
    let refetched = 0; for (const [id, c] of lim.calls.hist) if (c !== (before.get(id) || 0)) refetched++;
    ok(refetched === 1, 'a second start only re-asks what is missing (' + refetched + ')');
    // job file written with the new dir name; keys use the new letter only
    ok(fs.existsSync(path.join(dir, 'ratings', '59567.json')), 'job file'); ok(fs.existsSync(path.join(dir, 'kv', 'h_1000.json')), 'kv file h_<id>.json');
  }
  // 1b. (1.5.0) the bulk player list: one request instead of the pages, every player once; a cached paged list is still used as is
  {
    const dir = path.join(tmp, 'bulk'); const store = createStore(dir); await store.ready();
    const lim = mkLimiter({ bulk: true }); const R = createRatings({ store, limiter: lim, dataDir: dir, workers: 4, saveEvery: 50 });
    await R.start(59567);
    const st = await waitFor(async () => { const s = await R.getStatus(59567); return s.state !== 'running' ? s : null; });
    ok(st.total === N && lim.calls.bulk === 1 && lim.calls.pages === 0, 'bulk list: one request, no pages (' + lim.calls.bulk + '/' + lim.calls.pages + ') total ' + st.total);
    ok(!!store.info('p:59567:0'), 'bulk list cached under p:<tid>:0');
    const dir2 = path.join(tmp, 'legacy'); const store2 = createStore(dir2); await store2.ready();
    for (let p = 1; p <= 3; p++) await store2.put('p:59567:' + p, page(p));
    const lim2 = mkLimiter({ bulk: true }); const R2 = createRatings({ store: store2, limiter: lim2, dataDir: dir2, workers: 4, saveEvery: 50 });
    await R2.start(59567);
    const st2 = await waitFor(async () => { const s = await R2.getStatus(59567); return s.state !== 'running' ? s : null; });
    ok(st2.total === N && !lim2.calls.bulk && lim2.calls.pages === 0, 'pages cached by an older version: used as they are, nothing fetched (' + (lim2.calls.bulk || 0) + '/' + lim2.calls.pages + ')');
  }
  // 2. restart in the middle: no history is fetched twice, and the crawl resumes by itself
  {
    const dir = path.join(tmp, 'b'); let store = createStore(dir); await store.ready();
    const lim1 = mkLimiter({ delay: 15 }); let R = createRatings({ store, limiter: lim1, dataDir: dir, workers: 4, saveEvery: 5 });
    await R.start(1);
    await waitFor(async () => (await R.getStatus(1)).have >= 60);
    await R.shutdown();
    const haveAtStop = (await R.getStatus(1)).have;
    const savedState = JSON.parse(fs.readFileSync(path.join(dir, 'ratings', '1.json'), 'utf8')).state;
    ok(savedState === 'running', 'job file says running when stopped mid-way: ' + savedState);
    store = createStore(dir); await store.ready();
    const lim2 = mkLimiter(); R = createRatings({ store, limiter: lim2, dataDir: dir, workers: 4, saveEvery: 5 });
    ok((await R.getStatus(1)).state === 'paused', 'before resume it reports paused');
    ok(await R.resumeAll() === 1, 'resumeAll restarts it');
    const st = await waitFor(async () => { const s = await R.getStatus(1); return s.state !== 'running' ? s : null; });
    ok(st.have === N - 1, 'finished: ' + st.have);
    let twice = 0; for (const [id, c] of lim2.calls.hist) if (lim1.calls.hist.has(id) && (await store.hasFresh('h:' + id)) && c > 0 && id !== 1007 && id !== 1011) { /* fetched in run 1 AND run 2 */ if (lim1.calls.hist.get(id) && lim2.calls.hist.get(id)) twice++; }
    ok(twice <= 4, 'ids in flight at the stop may repeat (<= workers), nothing else did: ' + twice);
    ok(haveAtStop >= 60 && lim2.calls.hist.size <= N - haveAtStop + 4, `second run fetched ${lim2.calls.hist.size} of the ${N - haveAtStop} missing`);
  }
  // 2b. one player's history on demand (v1.4.3): works without a crawl, front of the queue, shared with the crawl, members only
  {
    const dir = path.join(tmp, 'one'); const store = createStore(dir); await store.ready();
    const lim = mkLimiter({ delay: 30 }); const R = createRatings({ store, limiter: lim, dataDir: dir, workers: 4, saveEvery: 5 });
    const [a, b] = await Promise.all([R.one(5, 1020), R.one(5, 1020)]);
    ok(lim.calls.hist.get(1020) === 1, 'two parallel requests for one player cost one OGS request: ' + lim.calls.hist.get(1020));
    ok(a.id === 1020 && a.n === 2 && a.rows[1][1] === 2520.5 && a.cached === false && b.rows.length === 2, 'rows returned: ' + JSON.stringify(a).slice(0, 120));
    ok(lim.calls.prio.get(1020) === 0, 'single-player fetch goes to the front of the queue (priority 0): ' + lim.calls.prio.get(1020));
    const c = await R.one(5, 1020); ok(c.cached === true && lim.calls.hist.get(1020) === 1, 'second ask is served from the store, no OGS request');
    ok((await store.get('h:1020', { peek: true })).d.n === 2, 'stored under the same h:<id> key as the crawl uses');
    ok((await R.getStatus(5)).state === 'idle', 'asking for one player does not start the crawl');
    let err = null; try { await R.one(5, 424242); } catch (e) { err = e; } ok(err && err.status === 404 && !lim.calls.hist.has(424242), 'a player outside the tournament: 404, no OGS request');
    err = null; try { await R.one(5, 'x'); } catch (e) { err = e; } ok(err && err.status === 400, 'bad id: 400');
    err = null; try { await R.one(5, 1007); } catch (e) { err = e; } ok(err && err.status === 502 && /Could not fetch/.test(err.message), 'OGS failure: 502 with a readable message');
    // the crawl that follows does not ask again for the one already cached
    await R.start(5); await waitFor(async () => (await R.getStatus(5)).state !== 'running');
    ok(lim.calls.hist.get(1020) === 1, 'the full crawl reuses the on-demand history (still one request for it)');
    const st = await R.getStatus(5); ok(st.have === N - 1, 'and counts it: ' + st.have);
  }
  // 3. a rate-limited text request waits and retries (real limiter, stubbed fetch)
  {
    const { createLimiter, ratingHistoryUrl, OGS_TERM } = require('../server/ogs');
    const seen = [];
    global.fetch = async (url, init) => {
      seen.push([url, init && init.headers && init.headers.Accept, init && init.redirect]);
      if (seen.length === 1) return { status: 429, ok: false, headers: new Map(), text: async () => 'slow down' };
      return { status: 200, ok: true, headers: new Map(), text: async () => tsv(5) };
    };
    const L = createLimiter({ rate: 50, capacity: 5 });
    const t = Date.now(); const text = await L.fetchRatingHistory(5);
    ok(text.startsWith('ended\t'), 'text body returned unparsed'); ok(seen.length === 2, 'retried after 429'); ok(Date.now() - t >= 4000, 'backed off ~4.8 s: ' + (Date.now() - t));
    ok(seen[0][0] === 'https://online-go.com/termination-api/player/5/v5-rating-history?speed=overall&size=0' && ratingHistoryUrl(5) === seen[0][0], 'exact URL');
    ok(/text\/plain/.test(seen[0][1]) && seen[0][2] === 'manual', 'text accept header, redirects not followed blindly');
    await assert.rejects(L.fetchRatingHistory('../x'), /Bad player id/); n++;
    await assert.rejects(L.fetchRatingHistory(0), /Bad player id/); n++;
    L.stats(); ok(L.stats().throttled === 1, 'throttle counted');
    // a redirect off the termination API is refused
    global.fetch = async () => ({ status: 302, ok: false, headers: { get: () => 'https://evil.example/x' }, text: async () => '' });
    await assert.rejects(L.fetchRatingHistory(6), /Refused redirect/); n++;
  }
  // 4. HTTP routes against a store that already has everything (no network): start/status/list, gzip
  {
    const dir = path.join(tmp, 'c'); process.env.DATA_DIR = dir; process.env.PORT = '0';
    const S = require('../server/server.js');
    await S.store.ready();
    for (let p = 1; p <= 3; p++) await S.store.put(`p:77:${p}`, page(p));
    for (const id of IDS) await S.store.put('h:' + id, { v: 1, id, speed: 'overall', f: Date.now(), n: 2, rows: [[1590000000, 1450, 350, 0, -1, 0], [1600000000 + id, 1500 + id + 0.5, 80, 1400, 1, 0]] });
    await new Promise(r => S.server.listen(0, '127.0.0.1', r)); const port = S.server.address().port;
    const req = (method, p, h) => new Promise((res, rej) => { const q = http.request({ host: '127.0.0.1', port, path: p, method, headers: h || {} }, r => { const b = []; r.on('data', c => b.push(c)); r.on('end', () => { let buf = Buffer.concat(b); if (r.headers['content-encoding'] === 'gzip') buf = zlib.gunzipSync(buf); res({ status: r.statusCode, body: buf.toString(), headers: r.headers }); }); }); q.on('error', rej); q.end(); });
    let r = await req('GET', '/api/tournaments/77/ratings/status'); ok(r.status === 200 && JSON.parse(r.body).state === 'idle', 'idle before start: ' + r.body);
    r = await req('GET', '/api/tournaments/77/ratings/start'); ok(r.status === 405, 'start needs POST');
    r = await req('POST', '/api/tournaments/77/ratings/start'); ok(r.status === 202, 'POST starts: ' + r.status);
    const st = await waitFor(async () => { const j = JSON.parse((await req('GET', '/api/tournaments/77/ratings/status')).body); return j.state === 'done' ? j : null; });
    ok(st.have === N && st.total === N && st.failed === 0, 'done: ' + JSON.stringify(st));
    r = await req('GET', '/api/tournaments/77/ratings?since=0&limit=500', { 'accept-encoding': 'gzip' });
    ok(r.status === 200 && r.headers['content-encoding'] === 'gzip', 'big list is gzipped'); const j = JSON.parse(r.body);
    ok(j.items.length === 230 && j.next === 230 && j.seq === 230 && j.items[0].rows.length === 2, 'list body');
    r = await req('GET', '/api/tournaments/77/ratings?since=225&limit=100'); ok(JSON.parse(r.body).items.length === 5, 'cursor');
    r = await req('POST', '/api/tournaments/77/ratings'); ok(r.status === 405, 'list is GET only');
    // 1.5.2: annulled markers from the cached histories (no OGS request): rated ids limited to this tournament's games, coverage per v2 history
    await S.store.put('r:77', [{ round_number: 1, matches: [{ gameid: 5001 }, { gameid: 5002 }, { gameid: 5003 }] }]);
    const fNow = Date.now();
    await S.store.put('h:1000', { v: 2, id: 1000, speed: 'overall', f: fNow, n: 2, rows: [[1590000000, 1450, 350, 0, -1, 0], [1600000000, 1500, 80, 1400, 1, 0]], g: [0, 5001], a: [] });
    await S.store.put('h:1001', { v: 2, id: 1001, speed: 'overall', f: fNow, n: 1, rows: [[1600000500, 1500, 80, 1400, 1, 0]], g: [9999], a: [5003] });
    r = await req('GET', '/api/tournaments/77/ratings/annulled'); const am = JSON.parse(r.body);
    ok(r.status === 200 && am.games === 3 && am.rated.join() === '5001' && am.annulled.join() === '5003', 'annulled marks: ' + r.body.slice(0, 200));
    ok(am.players.total === N && am.players.withIds === 2 && am.players.old === N - 2 && am.players.none === 0, 'marks player counts');
    ok(am.cov.length === 2 && am.cov[0][1] === Math.floor(fNow / 1000) - 3600 && am.cov[0][2] === 0, 'coverage = fetched time minus slack, from the start');
    r = await req('POST', '/api/tournaments/77/ratings/annulled'); ok(r.status === 405, 'annulled is GET only');
    r = await req('GET', '/api/tournaments/abc/ratings/status'); ok(r.status === 404, 'bad id -> 404');
    r = await req('GET', '/api/v1/players/5/rating_history?speed=overall'); ok(r.status === 403, 'the generic proxy still refuses unknown paths');
    S.server.close();
    await S.ratings.shutdown(); await S.crawler.shutdown();
  }
  console.log('ratings server checks passed:', n);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
