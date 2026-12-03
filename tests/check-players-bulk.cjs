// 1.5.0: the whole player list in one request (players/all -> termination-api/tournament/<id>/players), with the paged list as fallback.
//   node tests/check-players-bulk.cjs      (no network: real 59567 samples from tests/fixtures, a fetch stub, the real crawler/store)
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); };
const eq = (a, b, m) => { n++; assert.deepStrictEqual(a, b, m); };
const OGS = require('../src/2_engine.js');
const { normalizeApiPath, cacheKey, upstreamUrl, validBody } = require('../server/ogs');
const { createStore } = require('../server/store');
const { createCrawler } = require('../server/crawl');
const fx = f => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8'));

(async () => {
  // 1. allow-list, cache key, upstream URL
  for (const p of ['tournaments/59567/players/all', '/api/v1/tournaments/59567/players/all/', 'api/v1/tournaments/59567/players/all']) {
    const nrm = normalizeApiPath(p);
    eq([nrm, cacheKey(nrm), upstreamUrl(nrm)], ['tournaments/59567/players/all', 'p:59567:0', 'https://online-go.com/termination-api/tournament/59567/players'], 'bulk path ' + p);
  }
  for (const p of ['tournaments/59567/players/all//', 'tournaments/59567/players/allx', 'tournaments/x/players/all', 'tournaments/59567/players/all?x=1']) ok(normalizeApiPath(p) === null, 'refused ' + p);
  eq(cacheKey('tournaments/59567/players?page_size=100&page=3'), 'p:59567:3', 'paged keys unchanged');
  eq(upstreamUrl('tournaments/59567/players?page_size=100&page=3'), 'https://online-go.com/api/v1/tournaments/59567/players?page_size=100&page=3', 'paged upstream unchanged');
  ok(validBody('tournaments/1/players/all', { 5: { id: 5 } }) && !validBody('tournaments/1/players/all', []) && !validBody('tournaments/1/players/all', {}) && !validBody('tournaments/1/players/all', { a: 1 }), 'bulk body check');

  // 2. adapter: real 59567 data, the same 100 players read once each way (fetched seconds apart on 3 Dec 2026) give identical slim records
  const page = OGS.slimPlayersPage(fx('players59567-page1.json')), bulk = OGS.slimPlayersAll(fx('players59567-bulk-page1.json'));
  eq(bulk.count, 100, 'bulk count');
  const byId = new Map(bulk.results.map(r => [r.id, r]));
  let same = 0;
  for (const r of page.results) { eq(byId.get(r.id), r, 'player ' + r.id + ' identical'); same++; }
  ok(same === 100, '100 players identical');
  ok(bulk.results.every((r, i, a) => i === 0 || (a[i - 1].points || 0) >= (r.points || 0)), 'bulk sorted by points like the pages');
  for (const bad of [null, [], {}, 'x', { 1: { username: 'a' } }, { 1: { id: 1 } }]) {
    let threw = false; try { OGS.slimPlayersAll(bad); } catch (e) { threw = !!e.badShape; } ok(threw, 'bad shape throws: ' + JSON.stringify(bad));
  }

  // 3. engine getPlayers: bulk with a cache server; fallback to pages on 404 / 409 / bad shape / network error; browser-only = pages
  const P1 = fx('players59567-page1.json'), B1 = fx('players59567-bulk-page1.json');
  const pageBody = { count: 100, next: null, results: P1.results };
  let mode = 'ok', calls = [];
  global.fetch = async (url) => {
    calls.push(url);
    const json = b => ({ ok: true, status: 200, json: async () => b });
    if (/players\/all$/.test(url)) {
      if (mode === 'ok') return json(B1);
      if (mode === 'bad') return json([1, 2]);
      if (mode === 'net') throw new TypeError('Failed to fetch');
      return { ok: false, status: mode === '409' ? 409 : 404, json: async () => ({}) };
    }
    if (/players\?page_size=100&page=1$/.test(url)) return json(pageBody);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  await OGS.cacheReady();
  let t = 1000;
  for (const [m, src, nCalls] of [['ok', 'bulk', 1], ['404', 'pages', 2], ['409', 'pages', 2], ['bad', 'pages', 2], ['net', 'pages', 4]]) {
    mode = m; calls = []; await OGS.cacheClear();
    OGS.configure({ cacheEndpoint: p => 'http://cache.test/api/ogs/' + p });
    const r = await OGS.getPlayers(t++, { priority: 2 });
    ok(r.source === src && r.list.length === 100, `mode ${m}: source ${r.source}, ${r.list.length} players`);
    ok(calls.length === nCalls, `mode ${m}: ${calls.length} requests (${calls.map(u => u.replace(/.*\/api\/ogs\//, '')).join(', ')})`);
    eq(new Set(r.list.map(x => x.id)), new Set(P1.results.map(x => x.player.id)), `mode ${m}: same players`);
  }
  // paged list with a player repeated across pages (seen on 59567, whose order is not stable between equal scores): kept once
  OGS.configure({ cacheEndpoint: null });
  mode = 'ok'; calls = []; await OGS.cacheClear();
  const dupBody = { count: 101, next: null, results: P1.results };
  global.fetch = async (url) => { calls.push(url); const pg = /page=(\d+)/.exec(url); return { ok: true, status: 200, json: async () => (pg && pg[1] === '2' ? { count: 101, next: null, results: [P1.results[5]] } : dupBody) }; };
  OGS.configure({ apiBase: 'http://ogs.test/api/v1/' });
  const r2 = await OGS.getPlayers(t++, { priority: 2 });
  ok(r2.source === 'pages' && r2.list.length === 100 && calls.every(u => /players\?page_size=100&page=\d$/.test(u)), 'browser-only: pages only (no bulk call), duplicates dropped: ' + r2.list.length + ' / ' + calls.length + ' calls');

  // 4. server: a tournament cached by an older version (pages, no bulk record) keeps being served from its pages inside the window
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bulk-'));
  let clock = Date.UTC(2026, 11, 3, 12);
  const store = createStore(dir, { now: () => clock, staleGraceMs: 48 * 3600e3 }); await store.ready();
  const up = [];
  const limiter = { async fetchPath(p) { up.push(p);
    if (p === 'tournaments/7') return { id: 7, ended: null }; if (p === 'tournaments/7/rounds') return [];
    if (p === 'tournaments/7/players/all') return B1; if (/players\?/.test(p)) return pageBody; throw Object.assign(new Error('nope'), { status: 404 }); } };
  await store.put('t:7', { id: 7 }); await store.put('r:7', []); await store.put('p:7:1', pageBody);
  fs.mkdirSync(path.join(dir, 'crawls'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'crawls', '7.json'), JSON.stringify({ tid: 7, state: 'done', have: 0, total: 0, ids: [], cached: [], refreshedAt: clock - 3600e3 }));
  const crawler = createCrawler({ store, limiter, dataDir: dir, now: () => clock });
  let err = null; try { await crawler.serve('tournaments/7/players/all', { tid: 7 }); } catch (e) { err = e; }
  ok(err && err.status === 409 && up.length === 0, 'in the window, legacy pages: bulk request answered 409, no OGS request');
  const pg = await crawler.serve('tournaments/7/players?page_size=100&page=1', { tid: 7 });
  ok(pg.cache === 'HIT' && up.length === 0, 'and the page is served from the cache');
  clock += 25 * 3600e3; // the next daily refresh: the bulk list is fetched once and used from then on
  await crawler.ensureCrawl(7); await crawler.getJob(7).promise;
  ok(up.includes('tournaments/7/players/all') && !up.some(p => /players\?/.test(p)), 'next refresh cycle: the bulk list, no pages: ' + up.join(', '));
  ok(!!store.info('p:7:0'), 'bulk record stored');
  up.length = 0;
  const b = await crawler.serve('tournaments/7/players/all', { tid: 7 });
  ok(b.cache === 'HIT' && up.length === 0 && Object.keys(b.data).length === 100, 'then served from the cache');
  // a bad body from OGS is not stored
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bulk-'));
  const store2 = createStore(dir2, { now: () => clock }); await store2.ready();
  const { createLimiter } = require('../server/ogs');
  const realFetch = global.fetch;
  global.fetch = async () => ({ status: 200, ok: true, headers: { get: () => null }, text: async () => '[]' });
  const lim2 = createLimiter({ rate: 100 });
  const crawler2 = createCrawler({ store: store2, limiter: lim2, dataDir: dir2, now: () => clock });
  let e2 = null; try { await crawler2.serve('tournaments/8/players/all', {}); } catch (e) { e2 = e; }
  ok(e2 && e2.status === 502 && !store2.info('p:8:0'), 'bad bulk body: 502, nothing cached');
  global.fetch = realFetch;
  console.log('bulk player list checks passed:', n);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
