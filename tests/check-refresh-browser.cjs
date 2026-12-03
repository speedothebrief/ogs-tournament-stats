// Refresh rule in browser-only mode (no Node cache server): the same once-a-day gate, kept in this browser's cache (here: the in-memory fallback).
// OGS.analyze runs for real against a fake `fetch` that counts every request; the clock is injected with OGS.configure({ now }).
//   node tests/check-refresh-browser.cjs
const assert = require('assert');
const OGS = require('../src/2_engine.js');
let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); };
const H = 3600e3, MIN = 60e3, T0 = Date.UTC(2026, 11, 3, 12, 0, 0);
const clock = { t: T0 }; OGS.configure({ now: () => clock.t });
const up = { g11Ended: false };
const calls = [];
const take = () => calls.splice(0, calls.length);
const clockObj = () => ({ current_player: 3, last_move: clock.t - H, expiration: clock.t + 5 * H, black_time: { thinking_time: 5000 }, white_time: { thinking_time: 5000 }, black_player_id: 3, white_player_id: 4 });
const tc = { system: 'fischer', initial_time: 86400, time_increment: 43200, max_time: 172800, pause_on_weekends: false };
global.fetch = async (url) => {
  url = String(url); const p = url.replace('https://online-go.com/api/v1/', ''); calls.push(p);
  const json = b => ({ status: 200, ok: true, json: async () => b });
  if (p === 'tournaments/7') return json({ id: 7, name: 'Mock', tournament_type: 's_mcmahon', started: '2026-11-01T00:00:00Z', ended: null, active_round: 1, time_control_parameters: tc, settings: { num_rounds: 3 }, rounds: [], board_size: 19, rules: 'japanese', handicap: 0 });
  if (p === 'tournaments/7/rounds') return json([{ round_number: 1, byes: [], matches: [{ black: 1, white: 2, result: 'B+R', gameid: 10 }, { black: 3, white: 4, result: up.g11Ended ? 'W+R' : '', gameid: 11 }] }]);
  if (/^tournaments\/7\/players/.test(p)) return json({ count: 4, next: null, results: [1, 2, 3, 4].map(id => ({ player: { id, username: 'p' + id, ranking: 20 + id }, points: '1', rank: id })) });
  if (p === 'games/10') return json({ id: 10, tournament_round: 1, started: '2026-11-01T00:00:00Z', ended: '2026-11-02T00:00:00Z', outcome: 'Resignation', black_lost: false, white_lost: true, players: { black: { id: 1 }, white: { id: 2 } }, gamedata: { moves: [[3, 3, 100], [15, 15, 200]], phase: 'finished', width: 19, height: 19, time_control: tc } });
  if (p === 'games/11') return json({ id: 11, tournament_round: 1, started: '2026-11-01T00:00:00Z', ended: up.g11Ended ? '2026-12-04T00:00:00Z' : null, outcome: up.g11Ended ? 'Resignation' : '', black_lost: false, white_lost: up.g11Ended, players: { black: { id: 3 }, white: { id: 4 } }, gamedata: { moves: [[3, 3, 100]], phase: up.g11Ended ? 'finished' : 'play', width: 19, height: 19, clock: clockObj(), time_control: tc } });
  if (/^players\/\d+\/full$/.test(p)) { const id = Number(p.split('/')[1]); return json({ user: { id, username: 'p' + id, ranking: 20 + id }, active_games: id >= 3 && !up.g11Ended ? [{ id: 11, json: { tournament_id: 7, tournament_round: 1, black_player_id: 3, white_player_id: 4, players: { black: { username: 'p3' }, white: { username: 'p4' } }, moves: [[3, 3, 100]], phase: 'play', width: 19, height: 19, start_time: Math.floor((clock.t - 30 * H) / 1000), clock: clockObj(), time_control: tc } }] : [] }); }
  return { status: 404, ok: false, json: async () => ({}) };
};
const run = async () => { OGS.dropQueued(() => true); const M = await OGS.analyze(7, { now: clock.t }); await OGS.startFill(M, {}); return M; };
const asc = a => a.slice().sort();

(async () => {
  // first visit: everything is fetched, then the window starts
  let M = await run(); let c = asc(take());
  ok(M.t && M.rounds && M.players.length === 4, 'tournament loaded: ' + (M.errors || []).join('; '));
  ok(M.refresh && M.refresh.source === 'browser' && M.refresh.mode === 'cache' && M.refresh.refreshedAt === T0 && M.refresh.justRefreshed, 'first visit: refresh recorded');
  ok(['tournaments/7', 'tournaments/7/rounds', 'tournaments/7/players?page_size=100&page=1', 'games/10', 'players/3/full', 'players/4/full'].every(x => c.includes(x)), 'first visit requests: ' + c.join(', '));
  const firstGames = c.filter(x => x.startsWith('games/'));
  // 3 h later (all browser TTLs of 5-10 minutes are over): zero requests, data from cache
  clock.t = T0 + 3 * H + 12 * MIN; M = await run(); c = take();
  ok(c.length === 0, 'visit 3 h later makes ZERO requests: ' + c.join(', '));
  ok(M.t && M.players.length === 4 && M.holdouts.length === 1, 'and still shows the tournament and its open game');
  ok(M.refresh.mode === 'cache' && M.refresh.refreshedAt === T0 && M.refresh.nextAt === T0 + 24 * H && !M.refresh.justRefreshed, 'state: cached, last refreshed at T0, next at T0 + 24 h');
  const st = await OGS.refreshState(M); ok(st.mode === 'cache' && st.nextAt === T0 + 24 * H && st.forceAt === T0 + H, 'refreshState reports it (force allowed from T0 + 1 h)');
  // refresh now: refused before 1 h, no network; allowed after the minimum interval and then really refetches
  clock.t = T0 + 30 * MIN; M = await run(); take(); let err = null; try { await OGS.refreshNow(M); } catch (e) { err = e; }
  ok(err && err.status === 429 && err.retryAfterMs === 30 * MIN, 'refresh now within 1 h refused'); M = await run(); ok(take().length === 0, 'still cached after the refusal');
  // 24 h + : due -> open data refetched, finished game 10 not
  up.g11Ended = true; clock.t = T0 + 24 * H + MIN; M = await run(); c = asc(take());
  ok(c.includes('tournaments/7') && c.includes('tournaments/7/rounds') && c.includes('games/11') && !c.includes('games/10'), 'after 24 h: status + open game refetched, finished game not: ' + c.join(', '));
  ok(M.refresh.mode === 'cache' && M.refresh.refreshedAt === clock.t && M.refresh.justRefreshed, 'new refresh recorded');
  // ended game 11 is now immutable; a cached visit shows it; refresh now after 1 h works and skips both finished games
  clock.t += 2 * MIN; M = await run(); ok(take().length === 0, 'cached again');
  clock.t += 2 * H; M = await run(); const before = take(); ok(before.length === 0, 'inside the window (2 h after): cached'); await OGS.refreshNow(M); M = await run(); c = asc(take());
  ok(c.includes('tournaments/7') && c.includes('tournaments/7/rounds') && !c.includes('games/10') && !c.includes('games/11'), 'refresh now: status refetched, finished games not: ' + c.join(', '));
  // configurable window
  OGS.configure({ refreshMs: 2 * H, minForceMs: 10 * MIN }); clock.t += 3 * H; M = await run(); c = take(); ok(c.includes('tournaments/7'), 'refreshMs option: a 2 h window is over after 3 h');
  clock.t += 30 * MIN; M = await run(); ok(take().length === 0, 'and applies inside it');
  // eviction keeps records that expired less than two days ago
  const ev = OGS.pickEvictions([{ key: 'a', exp: clock.t - H, bytes: 1 }, { key: 'b', exp: clock.t - 3 * 24 * H, bytes: 1 }], 2, 100, 1, null, 2 * 24 * H);
  ok(ev.length === 1 && ev[0] === 'b', 'browser cache sweep keeps recently expired records');
  console.log('browser-only refresh checks passed:', n);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
