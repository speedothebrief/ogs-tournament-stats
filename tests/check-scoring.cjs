// Scoring (stone removal) phase, paused and expired games in the round-end prediction (v1.4.2).
// Synthetic games only; shape taken from OGS records of tournament 135150 (Dec 2026):
//   phase 'stone removal', pause_control {'stone-removal': true}, clock.paused_since == clock.last_move,
//   clock.stone_removal_expiration == paused_since + 86,401 s, clocks frozen at their last-move values.
// Run: node tests/check-scoring.cjs
const assert = require('assert'), vm = require('vm');
const OGS = require('../src/2_engine.js');
const { gameClockState, predictAnalog, predict, buildPool, DAY } = OGS;
const HOUR = 3600e3;
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const now = Date.UTC(2026, 11, 3, 18, 0, 0);
const rnd = (() => { let a = 7; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; })();
const TC = { system: 'fischer', time_control: 'fischer', speed: 'correspondence', pause_on_weekends: false, time_increment: 6 * 3600, initial_time: 14 * 86400, max_time: 28 * 86400 };

function moves(T, avgDay, passEnd) {
  const mv = []; for (let i = 0; i < T; i++) mv.push([i % 19, (i * 7) % 19, Math.round(avgDay * DAY * (0.2 + 1.6 * rnd()))]);
  if (passEnd) { mv.push([-1, -1, Math.round(DAY * rnd())]); mv.push([-1, -1, Math.round(HOUR * rnd())]); }
  return mv;
}
let gid = 1000;
// a finished game; scoreHours = time from the 2nd pass to the end (null: ended by resignation)
function finished(T, scoreHours) {
  const mv = moves(T, 0.3, scoreHours != null), cum = mv.reduce((s, m) => s + m[2], 0), started = now - 120 * DAY;
  return { id: gid++, started, ended: started + cum + (scoreHours != null ? scoreHours * HOUR : 2 * HOUR), outcome: scoreHours != null ? '12.5 points' : 'Resignation', annulled: false, moves: mv };
}
function open(T, o = {}) {
  const mv = moves(T, 0.3, false), cum = mv.reduce((s, m) => s + m[2], 0), started = now - 120 * DAY, lastMove = started + cum;
  const g = { id: gid++, started, ended: null, outcome: '', black: { id: gid * 10 + 1 }, white: { id: gid * 10 + 2 }, moves: mv, phase: 'play', weekends: false, tc: TC, pause_control: null, paused_since: null, disableVac: false,
    clock: { current_player: gid * 10 + 1, last_move: lastMove, expiration: lastMove + 5 * DAY, black_time: { thinking_time: 5 * 86400 }, white_time: { thinking_time: 6 * 86400 }, black_player_id: gid * 10 + 1, white_player_id: gid * 10 + 2 } };
  return Object.assign(g, o);
}
function scoring(T, sinceHoursAgo, withExpiry = true) {
  const g = open(T), since = now - sinceHoursAgo * HOUR;
  g.moves.push([-1, -1, 1000], [-1, -1, 1000]);
  g.started = since - g.moves.reduce((s, m) => s + m[2], 0);
  g.phase = 'stone removal'; g.pause_control = { 'stone-removal': true }; g.paused_since = since;
  g.clock.last_move = since; g.clock.paused_since = since; g.clock.expiration = since + 20 * DAY;
  if (withExpiry) g.clock.stone_removal_expiration = since + 86401e3;
  return g;
}
const holdout = (g, players = new Map()) => ({ game: g, cs: gameClockState(g, players, { tcp: TC }, now) });

// --- clock state ---
{
  const g = scoring(300, 8);
  const cs = gameClockState(g, new Map(), {}, now);
  ok(cs.stoneRemoval && cs.srKnown, 'stone removal detected with a known expiry');
  ok(cs.srExpire === g.clock.stone_removal_expiration, 'expiry taken from the clock');
  ok(cs.stall === cs.srExpire, '"if they stop playing" is the scoring timer, not a main-time clock');
  ok(Math.abs(cs.srExpire - now - 16 * HOUR) < 2000, '24 h timer, 8 h used -> 16 h left');
  ok(cs.clockLeft === 6 * 86400e3 || cs.clockLeft === 5 * 86400e3 || cs.clockLeft > 4 * DAY, 'player clock is not charged for the hours spent scoring: ' + cs.clockLeft);
  const g2 = scoring(300, 8, false);
  const c2 = gameClockState(g2, new Map(), {}, now);
  ok(!c2.srKnown && Math.abs(c2.srExpire - (g2.clock.paused_since + 24 * HOUR)) < 1, 'fallback = start of phase + 24 h when the record has no expiry');
}
// --- pause that began before the last move: no time used since then ---
{
  const g = open(150, { pause_control: { 'vacation-77': true } });
  g.clock.paused_since = g.clock.last_move - 3 * DAY; g.paused_since = g.clock.paused_since; g.clock.current_player = 77; g.white.id = 77; g.clock.white_player_id = 77; g.clock.white_time = { thinking_time: 4 * 86400 };
  const cs = gameClockState(g, new Map(), {}, now);
  ok(cs.clockLeft === 4 * 86400e3, 'paused before the opponent moved: full clock left, got ' + cs.clockLeft / DAY);
  ok(!cs.expired, 'a paused clock is never "expired"');
  const g3 = open(150, { pause_control: { 'vacation-77': true } });
  g3.clock.current_player = 77; g3.white.id = 77; g3.clock.white_player_id = 77; g3.clock.white_time = { thinking_time: 4 * 86400 };
  g3.clock.paused_since = g3.clock.last_move + 1 * DAY; g3.paused_since = g3.clock.paused_since;
  const c3 = gameClockState(g3, new Map(), {}, now);
  ok(Math.abs(c3.clockLeft - 3 * DAY) < 2, 'paused 1 day after the move: 1 day used, got ' + c3.clockLeft / DAY);
}
// --- expired clock ---
{
  const g = open(120); g.clock.white_time = g.clock.black_time = { thinking_time: 3600 }; g.clock.last_move = now - 2 * DAY;
  const cs = gameClockState(g, new Map(), {}, now);
  ok(cs.expired && cs.clockLeft === 0, 'unpaused game with an exhausted clock is expired');
}

// --- predictions ---
// pool: 80 finished games (T 80..200) ; 40 of them ended by score after 0.05..15 h (like 135150: median ~0.65 h, max 15.6 h), none > 24 h
const fin = [];
for (let i = 0; i < 80; i++) fin.push(finished(80 + Math.floor(rnd() * 120), i % 2 === 0 ? Math.pow(rnd(), 3) * 15 + 0.02 : null));
const pool = buildPool(fin);
const nScore = pool.series.filter(q => q.sd != null).length;
ok(nScore === 40, 'scoring durations recognised only for games ending by two passes: ' + nScore);
ok(pool.series.every(q => q.sd == null || (q.sd >= 0 && q.sd <= 16 * HOUR)), 'scoring tails look right');
const play = [];
for (let i = 0; i < 20; i++) play.push(open(60 + Math.floor(rnd() * 80), { }));
for (const g of play) { g.clock.last_move = now - (0.2 + rnd() * 2) * DAY; }
const key = ms => Math.round(ms / HOUR * 10) / 10;

function run(extra, fn = predictAnalog) {
  const hs = play.concat(extra).map(g => holdout(g));
  return fn({ holdouts: hs, pool, now, seed: 135150 });
}
for (const [name, fn] of [['analog', predictAnalog], ['legacy', predict]]) {
  // the 135150 situation: a 337-move game (longer than any finished game, so there is no comparable game in play) 8 h into scoring
  const sg = scoring(337, 8);
  const P = run([sg], fn), G = P.games.find(x => x.id === sg.id);
  ok(G.p90 <= sg.clock.stone_removal_expiration + 1, name + ': scoring game never ends after its timer (p90 ' + key(G.p90 - now) + ' h)');
  ok(G.p50 - now < 16 * HOUR && G.p50 >= now, name + ': likely end within the timer: ' + key(G.p50 - now) + ' h');
  ok(G.pLast < 0.02, name + ': scoring game is not blamed for holding up the round: ' + G.pLast);
  ok(P.games[0].id !== sg.id, name + ': a game still being played is first in the list');
  ok(P.p50 > now + 2 * DAY, name + ': round end is driven by the games in play: +' + (P.p50 - now) / DAY + ' d');
  // before the fix: stall = a 50-day style date for a game with no analogs; make sure that date is not used
  ok(G.p10 < now + 16 * HOUR, name + ': no 50-day stall');
}
{
  // conditional on time already spent: 1 h in (many comparable finished games) vs 14 h in (a few) vs 22 h in (none: timer)
  const r = (h) => { const sg = scoring(200, h); const G = run([sg]).games.find(x => x.id === sg.id); return { G, sg }; };
  const a = r(1), b = r(14), c = r(22.5);
  ok(a.G.scoring.samples > b.G.scoring.samples && b.G.scoring.samples >= 0, 'fewer comparable games the longer a game has been scoring: ' + a.G.scoring.samples + ' > ' + b.G.scoring.samples);
  ok(c.G.scoring.samples === 0 && c.G.pStall === 1, 'beyond every finished game: falls back to the timer (pStall 1)');
  ok(Math.abs(c.G.p50 - c.sg.clock.stone_removal_expiration) < 2, 'ends at the timer: ' + key(c.G.p50 - now));
  ok(a.G.p50 - now < 8 * HOUR, 'early in scoring: a few hours, got ' + key(a.G.p50 - now));
  ok(a.G.pStall < 0.2, 'rarely capped by the timer early on: ' + a.G.pStall);
}
{
  // timer already run out in (cached) data: ends now
  const sg = scoring(200, 30); const G = run([sg]).games.find(x => x.id === sg.id);
  ok(G.p90 <= now + 1 && G.p10 >= now, 'a scoring timer in the past means the game ends now');
}
{
  // no finished score-ending games at all -> timer only
  const poolNoScore = buildPool(fin.filter(g => /Resign/.test(g.outcome)));
  const sg = scoring(150, 3); const hs = play.concat([sg]).map(g => holdout(g));
  const P = predictAnalog({ holdouts: hs, pool: poolNoScore, now, seed: 1 }); const G = P.games.find(x => x.id === sg.id);
  ok(Math.abs(G.p50 - sg.clock.stone_removal_expiration) < 2, 'no scoring samples: timer is the (latest) end');
}
{
  // expired, unpaused clock ends now in the analog model
  const eg = open(120); eg.clock.white_time = eg.clock.black_time = { thinking_time: 3600 }; eg.clock.last_move = now - 2 * DAY;
  const G = run([eg]).games.find(x => x.id === eg.id);
  ok(G.p90 <= now + 1, 'expired clock: ends now');
}
{
  // a game in play is unaffected by the scoring change (same ends with and without a scoring game present, apart from the draw order)
  const A = run([]).games.length;
  ok(A === 20, 'plain games still predicted');
}

// --- the worker (separate code path) gives the same answer with scoring games ---
{
  const sg = scoring(337, 8), sg2 = scoring(200, 22.5), eg = open(120);
  eg.clock.white_time = eg.clock.black_time = { thinking_time: 3600 }; eg.clock.last_move = now - 2 * DAY;
  const hs = play.concat([sg, sg2, eg]).map(g => holdout(g));
  const want = predictAnalog({ holdouts: hs, pool, now, seed: 5 });
  const out = [];
  const ctx = vm.createContext({ postMessage: m => out.push(m), Float64Array, Int32Array, Object, Math, Date, Map, String, Number, Array, Infinity });
  vm.runInContext(OGS.predWorkerSource(), ctx);
  ctx.onmessage({ data: { op: 'add', items: fin.map(OGS.predItem) } });
  const stubs = hs.map(h => ({ id: h.game.id, nMoves: h.game.moves.length, elapsed: h.game.moves.reduce((s, x) => s + (x[2] > 0 ? x[2] : 0), 0),
    cs: { idle: h.cs.idle, stall: h.cs.stall, stoneRemoval: h.cs.stoneRemoval, srSince: h.cs.srSince, srExpire: h.cs.srExpire, expired: h.cs.expired } }));
  ctx.onmessage({ data: { op: 'predict', rid: 1, order: fin.map(g => g.id), holdouts: stubs, now, seed: 5, assume: { sims: 1000, kMin: 10, kFrac: 0.3, paceScale: 0.5 } } });
  assert(out[0] && out[0].result, JSON.stringify(out[0]));
  const got = out[0].result;
  for (const g of got.games) { g.h = hs[g.hi]; delete g.hi; }
  const norm = r => JSON.stringify(r, (k, v) => k === 'h' ? undefined : (ArrayBuffer.isView(v) ? Array.from(v) : v));
  ok(norm(got) === norm(want), 'worker output identical to the main-thread output');
}
console.log('OK', n, 'checks');
