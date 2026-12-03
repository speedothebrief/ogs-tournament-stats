// Refresh policy (v1.4.0): open games / tournament status are fetched from OGS at most once per REFRESH_HOURS per tournament.
// In-process tests use a mock OGS (counts every request) and an injectable clock; the HTTP tests spawn the real server with a fetch stub.
//   node tests/check-refresh.cjs
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn } = require('child_process');
const { createStore, pickEvictions } = require('../server/store');
const { createCrawler } = require('../server/crawl');
let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); };
const eq = (a, b, m) => { n++; assert.deepStrictEqual(a, b, m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const H = 3600e3, MIN = 60e3, T0 = Date.UTC(2026, 11, 3, 12, 0, 0);

/* ---- a mock OGS: tournament 7, games 10 (finished), 11 + 12 (open), one players page ---- */
function mockOgs() {
  const up = { g11: false, g12: false }; // flipped to true when the game ends upstream
  const calls = [];
  const game = (id, ended) => ({ id, ended: ended ? '2026-12-01T00:00:00Z' : null, gamedata: { moves: [[1, 1, 1]], phase: ended ? 'finished' : 'play' } });
  const inflight = new Map(); // like the real limiter: concurrent requests for one path share one OGS request
  const limiter = {
    fetchPath(p) {
      if (inflight.has(p)) return inflight.get(p);
      const pr = this.raw(p).finally(() => inflight.delete(p)); inflight.set(p, pr); return pr;
    },
    async raw(p) {
      calls.push(p); await new Promise(r => setImmediate(r));
      if (p === 'tournaments/7') return { id: 7, name: 'Mock', ended: null };
      if (p === 'tournaments/7/rounds') return [{ round_number: 1, byes: [], matches: [{ black: 1, white: 2, result: 'B+1', gameid: 10 }, { black: 3, white: 4, result: up.g11 ? 'W+2' : '', gameid: 11 }, { black: 5, white: 6, result: up.g12 ? 'B+R' : '', gameid: 12 }] }];
      if (p === 'tournaments/7/players/all') return { 1: { id: 1, username: 'a', ranking: 20, points: 1, rank: 0, disqualified: 0, resigned: 0, eliminated: 0 } };
      if (/^tournaments\/7\/players\?/.test(p)) return { count: 1, next: null, results: [{ player: { id: 1, username: 'a', ranking: 20 }, points: '1' }] };
      if (p === 'games/10') return game(10, true);
      if (p === 'games/11') return game(11, up.g11);
      if (p === 'games/12') return game(12, up.g12);
      if (/^players\/\d+\/full$/.test(p)) return { user: { id: Number(p.split('/')[1]) }, active_games: [] };
      throw Object.assign(new Error('unexpected ' + p), { status: 404 });
    }
  };
  return { limiter, calls, up, take() { const c = calls.slice(); calls.length = 0; return c; } };
}
async function rig(dir, clock, ogs, opts = {}) {
  const store = createStore(dir, { now: () => clock.t, staleGraceMs: opts.grace == null ? 48 * H : opts.grace }); await store.ready();
  const crawler = createCrawler({ store, limiter: ogs.limiter, dataDir: dir, refreshMs: opts.refreshMs, minForceMs: opts.minForceMs, now: () => clock.t });
  return { store, crawler };
}
const settle = async (crawler, tid = 7) => { const j = await crawler.ensureCrawl(tid); if (j.promise) await j.promise; return j; };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-'));
const GAME_PATHS = ['games/10', 'games/11', 'games/12'];
const asc = a => a.slice().sort();

(async () => {
  /* 1. first visit loads everything; a visit inside 24 h makes no OGS request; the gate also answers API requests from the cache */
  {
    const dir = tmp(), clock = { t: T0 }, ogs = mockOgs(); const { store, crawler } = await rig(dir, clock, ogs);
    let job = await settle(crawler);
    eq(asc(ogs.take()), asc(['tournaments/7', 'tournaments/7/rounds', 'tournaments/7/players/all', ...GAME_PATHS]), 'first visit fetches everything once');
    ok(job.state === 'done' && job.have === 3 && job.total === 3, 'first visit: crawl done');
    eq([job.refreshedAt, job.cycleStartedAt], [T0, null], 'refreshedAt stamped when the cycle completes');
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'crawls', '7.json'), 'utf8')); eq([file.refreshedAt, file.cycleStartedAt], [T0, null], 'persisted in the crawl state file');
    // 3 h later: everything from cache, zero requests (open games' 10-minute TTL is long gone)
    clock.t = T0 + 3 * H + 12 * MIN;
    ok(!store.isFresh(store.info('g:11')) && !store.isFresh(store.info('t:7')), 'precondition: the TTLs of the open game and the status are over');
    job = await settle(crawler); ok(!job.running && job.state === 'done', 'no crawl started inside the window');
    for (const p of ['tournaments/7', 'tournaments/7/rounds', 'tournaments/7/players/all', ...GAME_PATHS]) { const r = await crawler.serve(p, { tid: 7 }); ok(r.cache === 'HIT' && r.data, 'served from cache: ' + p); }
    eq(ogs.take(), [], 'visit 3 h after the refresh: ZERO OGS requests');
    const st = await crawler.getStatus(7); ok(st.refresh.mode === 'cache' && st.refresh.refreshedAt === T0 && st.refresh.nextAt === T0 + 24 * H && st.refresh.now === clock.t, 'status reports last refresh and next refresh');
    // a game request carrying only the tournament header obeys the gate; one without it keeps the old TTL behaviour
    const nohdr = await crawler.serve('games/11', {}); ok(nohdr.cache === 'MISS', 'no tournament given: ordinary TTL (expired -> fetched)'); eq(ogs.take(), ['games/11'], 'only that one request');
    // a record that was never cached is fetched (once), then cached for the window
    const f1 = await crawler.serve('players/99/full', { tid: 7 }); ok(f1.cache === 'MISS', 'missing record is fetched');
    clock.t += 5 * H; const f2 = await crawler.serve('players/99/full', { tid: 7 }); ok(f2.cache === 'HIT', 'then served from cache'); eq(ogs.take(), ['players/99/full'], 'one request in total for it');
    // 23 h 59 min after the refresh: still cached
    clock.t = T0 + 24 * H - MIN; job = await settle(crawler); eq(ogs.take(), [], 'just inside the window: still zero requests');
    // 2. after 24 h a visit refreshes the OPEN games only; the status/rounds/players are refreshed too; the finished game is not touched
    ogs.up.g11 = true;
    clock.t = T0 + 24 * H + MIN;
    const g = await crawler.gate(7); ok(g.mode === 'refresh' && g.since === clock.t, 'gate opens a refresh cycle when the window has passed');
    job = await settle(crawler);
    eq(asc(ogs.take()), asc(['tournaments/7', 'tournaments/7/rounds', 'tournaments/7/players/all', 'games/11', 'games/12']), 'after 24 h: status, rounds, players and the two OPEN games; NOT the finished game 10');
    ok(job.refreshedAt === clock.t && job.cycleStartedAt === null && job.state === 'done', 'cycle complete, new refreshedAt');
    ok(store.info('g:11').exp === 0, 'game 11 ended upstream: now stored as immutable');
    const r11 = await crawler.serve('games/11', { tid: 7 }); ok(r11.cache === 'HIT' && r11.data.ended, 'ended game served from cache');
    // a later cycle no longer fetches game 11 (finished) but still fetches 12
    clock.t += 25 * H; await settle(crawler);
    eq(asc(ogs.take()), asc(['tournaments/7', 'tournaments/7/rounds', 'tournaments/7/players/all', 'games/12']), 'finished games are never re-fetched');
    // the same cycle also covers requests from the page while the cycle is open: each record is fetched once per cycle
    clock.t += 25 * H; const a = await crawler.serve('tournaments/7', {}); const b = await crawler.serve('games/12', { tid: 7 }); await settle(crawler);
    const c = asc(ogs.take()); ok(c.filter(x => x === 'tournaments/7').length === 1 && c.filter(x => x === 'games/12').length === 1 && !c.includes('games/10') && !c.includes('games/11'), 'one fetch per record per cycle: ' + c.join(','));
    ok(a.cache === 'MISS' && (b.cache === 'MISS' || b.cache === 'HIT'), 'requests during an open cycle');
  }

  /* 3. restart: the window survives a new process; an interrupted cycle resumes without repeating work; an unfinished first crawl resumes */
  {
    const dir = tmp(), clock = { t: T0 }, ogs = mockOgs();
    let { crawler } = await rig(dir, clock, ogs); await settle(crawler); ogs.take(); await crawler.shutdown();
    clock.t = T0 + 5 * H;
    ({ crawler } = await rig(dir, clock, ogs));
    ok(await crawler.resumeAll() === 0, 'nothing to resume after a clean finish'); await settle(crawler); eq(ogs.take(), [], 'restart inside the window: zero requests');
    const st = await crawler.getStatus(7, { startIfNeeded: false }); ok(st.refresh.refreshedAt === T0 && st.refresh.mode === 'cache', 'refreshedAt persisted across restart');
    clock.t = T0 + 30 * H; ({ crawler } = await rig(dir, clock, ogs));
    ok(await crawler.resumeAll() === 0, 'a due refresh is not started by the restart itself (a visit does that)'); eq(ogs.take(), [], 'and nothing is fetched');
    // interrupt a refresh cycle half way: games/11 is fetched, then the process stops before games/12
    const slow = mockOgs(); let stopAfter11 = null; const inner = slow.limiter.fetchPath; let gate12;
    slow.limiter.fetchPath = async p => { if (p === 'games/12' && !gate12) { gate12 = true; slow.calls.push(p); await new Promise(() => {}); } return inner.call(slow.limiter, p); };
    ({ crawler } = await rig(dir, clock, slow)); const j = await crawler.ensureCrawl(7); await sleep(300);
    ok(j.running && j.cycleStartedAt === clock.t, 'cycle open and in progress ' + JSON.stringify([j.running, j.cycleStartedAt, clock.t, j.state, j.error])); const seen = slow.take(); ok(seen.includes('games/11') && seen.includes('games/12') && !seen.includes('games/10'), 'cycle got to the open games: ' + seen);
    await crawler.shutdown(); // writes the state; the pending request is abandoned with the "process"
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'crawls', '7.json'), 'utf8')); ok(saved.cycleStartedAt === clock.t && saved.refreshedAt === T0, 'open cycle persisted (refreshedAt still the old one)');
    clock.t += 20 * MIN; const after = mockOgs(); ({ crawler } = await rig(dir, clock, after));
    ok(await crawler.resumeAll() === 1, 'unfinished refresh cycle resumes after restart'); const j2 = crawler.getJob(7); await j2.promise;
    eq(after.take(), ['games/12'], 'resumed cycle fetches only what the interrupted one had not finished (games/11 was already refreshed in it)');
    ok(j2.refreshedAt === clock.t && j2.cycleStartedAt === null, 'cycle completes and stamps refreshedAt');
    // unfinished FIRST crawl: nothing was ever completed. A game record missing inside the window is fetched; present ones are not.
    const dir2 = tmp(), c2 = { t: T0 }, o2 = mockOgs(); ({ crawler } = await rig(dir2, c2, o2)); await settle(crawler); o2.take();
    fs.unlinkSync(path.join(dir2, 'kv', 'g_12.json')); c2.t = T0 + H; const rg = await rig(dir2, c2, o2);
    ok(await rg.crawler.resumeAll() === 1, 'missing game inside the window: crawl resumes'); await rg.crawler.getJob(7).promise; eq(o2.take(), ['games/12'], 'only the missing game, nothing else');
  }

  /* 4. manual refresh: needs a deliberate call and a minimum interval since the last refresh */
  {
    const dir = tmp(), clock = { t: T0 }, ogs = mockOgs(); const { crawler } = await rig(dir, clock, ogs); await settle(crawler); ogs.take();
    clock.t = T0 + 20 * MIN;
    let err = null; try { await crawler.forceRefresh(7); } catch (e) { err = e; }
    ok(err && err.status === 429 && err.retryAfterMs === 40 * MIN, 'refresh now within the minimum interval is refused (429) and says when'); eq(ogs.take(), [], 'and fetched nothing');
    clock.t = T0 + 61 * MIN; const r = await crawler.forceRefresh(7); ok(r.started, 'allowed after the minimum interval'); await crawler.getJob(7).promise;
    eq(asc(ogs.take()), asc(['tournaments/7', 'tournaments/7/rounds', 'tournaments/7/players/all', 'games/11', 'games/12']), 'forced refresh: open games + status, still not the finished one');
    clock.t += 30 * MIN; let err2 = null; try { await crawler.forceRefresh(7); } catch (e) { err2 = e; } ok(err2 && err2.status === 429, 'the interval restarts after a refresh');
  }

  /* 5. files written before 1.4.0, and the knobs */
  {
    const dir = tmp(); fs.mkdirSync(path.join(dir, 'crawls'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'crawls', '7.json'), JSON.stringify({ tid: 7, state: 'done', have: 3, total: 3, ids: [10, 11, 12], cached: [10, 11, 12], startedAt: T0 - H, updatedAt: T0 - 2 * H, error: null }));
    const clock = { t: T0 }, ogs = mockOgs(); const { crawler, store } = await rig(dir, clock, ogs);
    for (const [id, ended] of [[10, 1], [11, 0], [12, 0]]) await store.put('g:' + id, { id, ended: ended ? 'x' : null });
    const st = await crawler.getStatus(7, { startIfNeeded: false }); ok(st.refresh.refreshedAt === T0 - 2 * H, 'a finished pre-1.4.0 crawl counts as refreshed when it finished');
    eq(pickEvictions([{ key: 'a', exp: T0 - H, bytes: 1 }, { key: 'b', exp: T0 - 3 * H, bytes: 1 }, { key: 'c', exp: 0, bytes: 1 }], 3, 100, 1, null, 2 * H, T0), ['b'], 'expired entries are swept only after the grace period');
    const w = await rig(tmp(), { t: T0 }, mockOgs(), { refreshMs: 2 * H }); ok(w.crawler.config.refreshMs === 2 * H && w.crawler.config.minForceMs === H, 'refreshMs / minForceMs options');
    const d = await rig(tmp(), { t: T0 }, mockOgs()); ok(d.crawler.config.refreshMs === 24 * H, 'default window is 24 h');
  }

  /* 6. the real server over HTTP: REFRESH_HOURS / REFRESH_MIN_MINUTES env, the refresh endpoint, X-OGS-Tournament, restart */
  {
    const stub = '/tmp/refresh-fetch-stub.js'; const log = '/tmp/refresh-fetch.log';
    fs.writeFileSync(stub, `const fs=require('fs');global.fetch=async(u,o)=>{u=String(u);const inm=o&&o.headers&&o.headers['If-None-Match'];fs.appendFileSync(${JSON.stringify(log)},u+(inm?' (If-None-Match)':'')+'\\n');
      const p=u.replace('https://online-go.com/api/v1/','').replace('https://online-go.com/termination-api/game/','tgame/').replace('https://online-go.com/termination-api/tournament/','ttour/');
      const j=(b,et)=>({status:200,ok:true,headers:{get:k=>k==='etag'?(et||null):null},text:async()=>JSON.stringify(b)});
      if(p==='tournaments/7')return j({id:7,name:'Mock'});
      if(p==='tournaments/7/rounds')return j([{round_number:1,byes:[],matches:[{black:1,white:2,result:'B+1',gameid:10},{black:3,white:4,result:'',gameid:11}]}]);
      if(p==='ttour/7/players')return j({1:{id:1,username:'a',ranking:20,points:0,rank:0,disqualified:0,resigned:0,eliminated:0}});
      if(/^tournaments\\/7\\/players/.test(p))return j({count:1,next:null,results:[{player:{id:1,username:'a',ranking:20}}]});
      if(p==='tgame/10')return j({game_id:10,phase:'finished',end_time:1767225600,winner:1,black_player_id:1,white_player_id:2,moves:[]},'W/"g10"');
      if(p==='tgame/11'){if(inm==='W/"g11"')return {status:304,ok:false,headers:{get:k=>k==='etag'?'W/"g11"':null},text:async()=>''};return j({game_id:11,phase:'play',black_player_id:3,white_player_id:4,moves:[]},'W/"g11"');}
      if(/^players\\/\\d+\\/full$/.test(p))return j({user:{id:1},active_games:[]});
      return {status:404,ok:false,headers:{get:()=>null},text:async()=>'{}'};};`);
    const req = (port, p, method = 'GET', headers = {}) => new Promise((res, rej) => { const q = http.request({ host: '127.0.0.1', port, path: p, method, headers }, r => { const b = []; r.on('data', c => b.push(c)); r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: Buffer.concat(b).toString() })); }); q.on('error', rej); q.end(); });
    const calls = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(u => u.replace('https://online-go.com/api/v1/', '').replace('https://online-go.com/termination-api/game/', 'games/').replace(/https:\/\/online-go\.com\/termination-api\/tournament\/(\d+)\/players/, 'tournaments/$1/players/all')); } catch (e) { return []; } };
    const clear = () => { try { fs.unlinkSync(log); } catch (e) {} };
    const kids = new Set(); process.on('exit', () => { for (const k of kids) try { k.kill('SIGKILL'); } catch (e) {} });
    let port = 18940; const launch = async (dir, env) => { port++; const p = spawn('node', ['-r', stub, path.join(__dirname, '..', 'server', 'server.js')], { env: Object.assign({}, process.env, { DATA_DIR: dir, PORT: String(port), STATIC_DIR: path.join(__dirname, '..') }, env), stdio: 'ignore' }); kids.add(p); for (let i = 0; i < 100; i++) { try { await req(port, '/api/health'); break; } catch (e) { await sleep(100); } } return { p, port }; };
    const stop = s => new Promise(r => { s.p.on('exit', r); s.p.kill('SIGTERM'); });
    // env knobs
    for (const [env, hours, mins] of [[{}, 24, 60], [{ REFRESH_HOURS: '48', REFRESH_MIN_MINUTES: '15' }, 48, 15], [{ REFRESH_HOURS: 'junk', REFRESH_MIN_MINUTES: '-5' }, 24, 60]]) {
      const s = await launch(tmp(), env); const h = JSON.parse((await req(s.port, '/api/health')).body); eq([h.refreshHours, h.refreshMinMinutes], [hours, mins], 'env ' + JSON.stringify(env)); await stop(s);
    }
    // a window of 3 s: first visit, cached visit, restart, visit after the window
    const dir = tmp(); clear();
    let s = await launch(dir, { REFRESH_HOURS: String(3 / 3600), REFRESH_MIN_MINUTES: String(1 / 60 * 2) }); // 3 s window, 2 s minimum interval
    const hdr = { 'X-OGS-Tournament': '7' };
    let r = await req(s.port, '/api/v1/tournaments/7'); ok(r.status === 200 && r.headers['x-ogs-cache'] === 'MISS', 'first visit loads from OGS');
    for (let i = 0; i < 60 && !(JSON.parse((await req(s.port, '/api/tournaments/7/status')).body).state === 'done'); i++) await sleep(100);
    const first = calls(); ok(first.includes('games/10') && first.includes('games/11') && first.includes('tournaments/7/rounds'), 'first visit fetched the tournament: ' + first.join(','));
    clear();
    r = await req(s.port, '/api/v1/tournaments/7'); ok(r.headers['x-ogs-cache'] === 'HIT', 'second request: HIT');
    await req(s.port, '/api/v1/games/11', 'GET', hdr); await req(s.port, '/api/tournaments/7/status'); await sleep(300); eq(calls(), [], 'within the window: no OGS request (page + status)');
    const st = JSON.parse((await req(s.port, '/api/tournaments/7/status')).body); ok(st.refresh && st.refresh.mode === 'cache' && st.refresh.refreshedAt && st.refresh.windowMs === 3000, 'status carries the refresh info');
    r = await req(s.port, '/api/tournaments/7/refresh', 'GET'); ok(r.status === 405, 'refresh needs POST');
    r = await req(s.port, '/api/tournaments/7/refresh', 'POST'); ok(r.status === 400, 'refresh needs the X-OGS-Refresh header');
    r = await req(s.port, '/api/tournaments/7/refresh', 'POST', { 'X-OGS-Refresh': '1' }); ok(r.status === 429 && r.headers['retry-after'], 'refresh now inside the minimum interval: 429 + Retry-After'); eq(calls(), [], 'nothing fetched');
    await stop(s); s = await launch(dir, { REFRESH_HOURS: String(3 / 3600), REFRESH_MIN_MINUTES: String(1 / 60 * 2) });
    r = await req(s.port, '/api/v1/tournaments/7'); ok(r.headers['x-ogs-cache'] === 'HIT', 'after a restart (inside the window): HIT'); await sleep(200); eq(calls(), [], 'restart inside the window: nothing fetched');
    await sleep(3500); // the window is over
    r = await req(s.port, '/api/v1/tournaments/7'); ok(r.headers['x-ogs-cache'] === 'MISS', 'after the window: refreshed'); await sleep(1500);
    const second = calls(); ok(second.includes('games/11 (If-None-Match)') && second.includes('tournaments/7') && !second.some(c => c.startsWith('games/10')), 'after the window: open game re-checked (conditional, its stored ETag), finished game not: ' + second.join(','));
    clear(); await sleep(2200); // minimum interval (2 s) is over, window (3 s since the refresh) is not necessarily
    r = await req(s.port, '/api/tournaments/7/refresh', 'POST', { 'X-OGS-Refresh': '1' }); ok(r.status === 202 || r.status === 200, 'refresh now after the minimum interval is accepted: ' + r.status);
    for (let i = 0; i < 40 && calls().length < 4; i++) await sleep(100); await sleep(300);
    const forced = calls(); ok(forced.some(c => c.startsWith('games/11')) && !forced.some(c => c.startsWith('games/10')), 'forced refresh: open game only: ' + forced.join(','));
    const g11 = JSON.parse((await req(s.port, '/api/v1/games/11', 'GET', hdr)).body); ok(g11 && g11.game_id === 11 && g11.phase === 'play', 'after a 304 the stored game is still served');
    await stop(s);
  }
  console.log('refresh policy checks passed:', n);
})().catch(e => { console.error(e); process.exit(1); });
