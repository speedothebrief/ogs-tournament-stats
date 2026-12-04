// 1.5.1: game records from termination-api/game/<id> next to api/v1/games/<id> records (cached before 1.5.1, or browser-only mode).
//   node tests/check-game-shapes.cjs     (no network: real 135150 games fetched both ways seconds apart, mock OGS for the crawler)
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); };
const eq = (a, b, m) => { n++; assert.deepStrictEqual(a, b, m); };
const OGS = require('../src/2_engine.js');
const { upstreamUrl, isTermGame, createLimiter } = require('../server/ogs');
const { createStore, isFinishedGame } = require('../server/store');
const { createCrawler } = require('../server/crawl');
const fx = f => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8'));

(async () => {
  // 1. upstream URL: games from the termination API by default, api/v1 with gameApi 'v1'; cache key unchanged
  eq(upstreamUrl('games/82734520'), 'https://online-go.com/termination-api/game/82734520', 'games -> termination-api');
  eq(upstreamUrl('games/82734520', 'v1'), 'https://online-go.com/api/v1/games/82734520', 'OGS_GAME_API=v1 -> api/v1');
  eq(createLimiter({ gameApi: 'v1' }).stats().gameApi, 'v1', 'limiter knob'); eq(createLimiter().stats().gameApi, 'term', 'default');

  // 2. the same real game both ways slims to the same record, except: start/end times (OGS gives whole seconds: < 2 s), the rank stored
  //    with the record (not shown any more: see sideRank), country (not in the termination shape; the app takes it from the player list),
  //    and annulled (not in the termination shape: false). Open games: v1 sets black_lost and white_lost both true until the game ends.
  const IGN = new Set(['started', 'ended', 'black', 'white', 'annulled', 'annulledKnown', 'blackLost', 'whiteLost']); // annulledKnown (1.5.2): only v1 records carry the flag
  for (const id of [82734520, 91435304, 91434439]) {
    const v1 = fx(`game${id}-v1.json`), tm = fx(`game${id}-term.json`);
    ok(isTermGame(tm) && !isTermGame(v1) && OGS.isTermGame(tm) && !OGS.isTermGame(v1), id + ': shape detection');
    const a = OGS.slimGame(v1), b = OGS.slimGame(tm);
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!IGN.has(k)) eq(b[k], a[k], `${id}: ${k} equal`);
    ok(Math.abs(b.started - a.started) < 2000 && (a.ended == null ? b.ended == null : Math.abs(b.ended - a.ended) < 2000), id + ': times within 2 s');
    for (const c of ['black', 'white']) { eq(b[c].id, a[c].id, id + ' ' + c + ' id'); eq(b[c].username, a[c].username, id + ' ' + c + ' username'); }
    eq(OGS.gameWinner(b), OGS.gameWinner(a), id + ': same winner');
    ok(b.annulled === false, id + ': annulled false');
    ok(a.annulledKnown === true && !b.annulledKnown && a.ranked === true && b.ranked === true, id + ': annulledKnown only on v1, ranked on both');
    if (!a.ended) {
      // the prediction's view of the clock is identical
      const now = Date.now(), t = { tcp: {}, disableVacation: false };
      const csA = OGS.gameClockState(a, new Map(), t, now), csB = OGS.gameClockState(b, new Map(), t, now);
      eq(csB, csA, id + ': gameClockState identical');
    }
  }
  const sr = OGS.slimGame(fx('game91435304-term.json'));
  ok(sr.phase === 'stone removal' && sr.clock.stone_removal_expiration > 0 && sr.pause_control && sr.pause_control['stone-removal'] && sr.paused_since > 0, 'stone removal: phase, timer, pause_control, paused_since present');
  // winner -> lost flags, including a tie (no winner id)
  const fin = OGS.slimTermGame({ game_id: 1, phase: 'finished', end_time: 100, winner: 22, black_player_id: 11, white_player_id: 22 });
  ok(fin.blackLost === true && fin.whiteLost === false && OGS.gameWinner(fin) === 'white', 'white won');
  const tie = OGS.slimTermGame({ game_id: 2, phase: 'finished', end_time: 100, winner: 0, black_player_id: 11, white_player_id: 22 });
  ok(OGS.gameWinner(tie) === 'tie', 'no winner id: tie');

  // 3. side ranks come from the player list (current rank) whichever shape the game came in; the record's own rank is only a fallback
  const g = OGS.slimGame(fx('game82734520-v1.json'));
  const M = { playersById: new Map([[g.black.id, { id: g.black.id, ranking: 25.5, dev: 70 }], [g.white.id, { id: g.white.id, ranking: 31.2, dev: 200 }]]) };
  eq(OGS.sideRank(M, g.black), { rank: 25.5, provisional: false, current: true }, 'black: current rank');
  eq(OGS.sideRank(M, g.white), { rank: 31.2, provisional: true, current: true }, 'white: current rank, provisional by deviation');
  eq(OGS.sideRank({ playersById: new Map() }, g.black).current, false, 'not in the list: fallback to the record');
  eq(OGS.sideRank(null, null).rank, null, 'nothing: null');

  // 4. store: a finished termination record is immutable like a v1 one; the ETag is kept with the record
  ok(isFinishedGame('g:1', fx('game82734520-term.json')) && !isFinishedGame('g:1', fx('game91434439-term.json')) && isFinishedGame('g:1', fx('game82734520-v1.json')), 'isFinishedGame both shapes');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shapes-'));
  let clock = Date.UTC(2026, 11, 3, 12);
  const store = createStore(dir, { now: () => clock, staleGraceMs: 48 * 3600e3 }); await store.ready();
  await store.put('g:5', { id: 5, ended: '2026-01-01T00:00:00Z', gamedata: { phase: 'finished', moves: [] } }); // finished, v1, cached long ago
  await store.put('g:6', { id: 6, ended: null, gamedata: { phase: 'play', moves: [[1, 1, 5]] } });            // open, v1, cached long ago
  const put = await store.put('g:5', { game_id: 5, phase: 'finished', end_time: 99, moves: [] }, undefined, { etag: 'W/"x"' });
  ok(put.immutable && (await store.get('g:5', { peek: true })).d.gamedata, 'a finished v1 record is never replaced');

  // 5. crawler: finished v1 games are not fetched; an open v1 game is fetched in full (no If-None-Match: it has no ETag) and replaced by
  //    the termination record with its ETag; the next refresh is conditional; 304 keeps the body; 200 replaces body and ETag
  const up = []; let g6 = { game_id: 6, phase: 'play', moves: [[1, 1, 5], [2, 2, 7]], black_player_id: 1, white_player_id: 2 }, g6tag = 'W/"a"';
  const limiter = { async fetchPath(p, o = {}) {
    up.push(p + (o.etag ? ' INM ' + o.etag : ''));
    if (p === 'tournaments/9') return { id: 9 }; if (p === 'tournaments/9/rounds') return [{ round_number: 1, matches: [{ gameid: 5 }, { gameid: 6 }] }];
    if (p === 'tournaments/9/players/all') return { 1: { id: 1, username: 'a' } };
    if (p === 'games/6') { if (o.etag && o.etag === g6tag) return { __ogsMeta: true, body: null, etag: g6tag, notModified: true }; return o.meta ? { __ogsMeta: true, body: g6, etag: g6tag, notModified: false } : g6; }
    throw Object.assign(new Error('unexpected ' + p), { status: 404 }); } };
  fs.mkdirSync(path.join(dir, 'crawls'), { recursive: true });
  const crawler = createCrawler({ store, limiter, dataDir: dir, now: () => clock });
  clock += 3600e3; // the records above were cached an hour before this first visit
  await crawler.ensureCrawl(9); await crawler.getJob(9).promise;
  eq(up.filter(p => p.startsWith('games/')), ['games/6'], 'first cycle: only the open game, unconditionally (the v1 record has no ETag)');
  let r6 = await store.get('g:6', { peek: true });
  ok(isTermGame(r6.d) && r6.etag === 'W/"a"' && store.info('g:6').etag === 'W/"a"', 'open game now in the termination shape with its ETag');
  up.length = 0; clock += 25 * 3600e3;
  await crawler.ensureCrawl(9); await crawler.getJob(9).promise;
  eq(up.filter(p => p.startsWith('games/')), ['games/6 INM W/"a"'], 'next cycle: conditional request');
  r6 = await store.get('g:6', { peek: true });
  ok(r6.d.moves.length === 2 && r6.ts === clock && r6.etag === 'W/"a"', '304: same body, new timestamp, ETag kept');
  up.length = 0; clock += 25 * 3600e3; g6 = Object.assign({}, g6, { moves: [...g6.moves, [3, 3, 9]] }); g6tag = 'W/"b"';
  await crawler.ensureCrawl(9); await crawler.getJob(9).promise;
  r6 = await store.get('g:6', { peek: true });
  ok(r6.d.moves.length === 3 && r6.etag === 'W/"b"', 'changed game: new body and ETag');
  // a stray 304 for a record that is not in the termination shape: asked again unconditionally, never paired with the old body
  await store.put('g:6', { id: 6, ended: null, gamedata: { phase: 'play', moves: [] } }, undefined, { etag: 'W/"b"' }); // (cannot happen in practice)
  up.length = 0; clock += 25 * 3600e3; g6tag = 'W/"b"';
  await crawler.ensureCrawl(9); await crawler.getJob(9).promise;
  r6 = await store.get('g:6', { peek: true });
  ok(isTermGame(r6.d) && up.filter(p => p.startsWith('games/')).length === 2, 'a 304 against a non-termination body is refetched in full: ' + up.join(', '));
  // the browser gets either shape from /games listing and slims both
  const list = await crawler.listGames(9, 0, 10);
  const slim = list.games.map(OGS.slimGame);
  ok(slim.length === 2 && slim.find(x => x.id === 5).ended && slim.find(x => x.id === 6).moves.length === 3, 'listGames: v1 + termination records slim side by side');
  // 6. the real limiter: a conditional request goes out with fetch cache mode 'no-cache' (else fetch adds Cache-Control/Pragma no-cache and
  //    OGS answers 200 instead of 304), the If-None-Match header and the termination URL; a 304 resolves as notModified
  const real = global.fetch; const seen = [];
  global.fetch = async (u, o) => { seen.push({ u: String(u), o });
    const h = k => (k === 'etag' ? 'W/"z"' : null);
    if (o.headers['If-None-Match'] === 'W/"z"') return { status: 304, ok: false, headers: { get: h }, text: async () => '' };
    return { status: 200, ok: true, headers: { get: h }, text: async () => JSON.stringify({ game_id: 77, phase: 'play' }) }; };
  const L = createLimiter({ rate: 100 });
  const m1 = await L.fetchPath('games/77', { meta: true }), m2 = await L.fetchPath('games/77', { meta: true, etag: m1.etag });
  ok(seen[0].u === 'https://online-go.com/termination-api/game/77' && !seen[0].o.cache && !seen[0].o.headers['If-None-Match'], 'plain request');
  ok(seen[1].o.cache === 'no-cache' && seen[1].o.headers['If-None-Match'] === 'W/"z"', 'conditional request: no-cache mode + If-None-Match');
  ok(m1.etag === 'W/"z"' && m1.body.game_id === 77 && m2.notModified && m2.body === null && L.stats().notModified === 1, '200 then 304');
  global.fetch = real;
  console.log('game shape checks passed:', n);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
