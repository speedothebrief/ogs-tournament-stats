// Unit checks: rank conversion, TSV parsing, history packing, distribution, rank summary (synthetic cases).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const OGS = require('../src/2_engine.js');
const { parseHistoryTsv, compactHistory } = require('../server/ratings.js');
let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); };
const near = (a, b, e, m) => { n++; assert.ok(Math.abs(a - b) <= e, `${m}: ${a} vs ${b}`); };

// --- 1. rank formula vs what OGS itself reports (real tournament-59567 players pages, if present on this box)
near(OGS.ratingToRank(1191.36), 18.97, 0.01, 'anoek 1191.36 -> ~18.97');
let checked = 0, exact = 0, clamped = 0;
for (const dir of ['/tmp/perf59567/data/kv']) {
  if (!fs.existsSync(dir)) continue;
  const seen = new Map();
  for (const f of fs.readdirSync(dir)) {
    if (!/^p_59567_\d+\.json$/.test(f)) continue;
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).d;
    for (const r of d.results || []) { const o = r.player.ratings && r.player.ratings.overall; if (o && r.player.ranking != null) seen.set(r.player.id, [o.rating, r.player.ranking]); }
  }
  for (const [, [rating, ranking]] of seen) {
    checked++;
    const k = OGS.ratingToRank(rating);
    if (Math.abs(k - ranking) < 1e-6) exact++;
    else if ((k < 5 && ranking === 5) || (k > 38 && ranking === 38)) clamped++; // tournament min/max ranking limits
    else assert.fail(`rank mismatch ${rating} -> ${k} vs ${ranking}`);
  }
}
console.log(`rank formula: ${checked} real players, ${exact} exact (1e-6), ${clamped} at the API's 25k-9d limits, 0 other`);
if (checked) { ok(exact + clamped === checked, 'all accounted for'); }

// --- 2. TSV parsing
const sample = '/tmp/rh/p203945_overall.tsv';
if (fs.existsSync(sample)) {
  const txt = fs.readFileSync(sample, 'utf8');
  const { rows, skipped } = parseHistoryTsv(txt);
  ok(rows.length === 585 && skipped === 0, 'real sample rows ' + rows.length);
  ok(rows.every((r, i) => i === 0 || rows[i - 1][0] <= r[0]), 'oldest first');
  ok(rows[0][4] === -1, 'initial rating row has outcome -1');
  ok(rows[rows.length - 1][1] === 2349.23 && rows[rows.length - 1][0] === 1755616121, 'newest row');
  const c = compactHistory(203945, txt, 1); ok(c.n === 585 && c.v === 2 && c.g.length === 585 && c.g.every(Number.isInteger) && Array.isArray(c.a), 'compact v2 with game ids');
  console.log('compact JSON bytes for the 585-row sample:', JSON.stringify(c).length, '(TSV was', txt.length, ')');
}
const T1 = 'ended\tgame_id\tplayed_black\thandicap\trating\tdeviation\tvolatility\topponent_id\topponent_rating\topponent_deviation\toutcome\textra\tannulled\tresult\n' +
  '300\t3\t1\t0\t1500.123\t80.04\t0.06\t9\t1400.4\t70\t1\tnull\t0\tResignation\n' +
  '200\t2\t0\t2\t1480\t81\t0.06\t8\t1600\t70\t0\tnull\t1\tTimeout\n' + // annulled -> dropped
  'garbage line\n' +
  '100\t1\t0\t0\t1450\t90\t0.06\t7\t1450\t70\t0\tnull\t0\tResignation\n' +
  '100\t0\t0\t0\t1500\t350\t0.06\t0\t0\t0\t-1\t{"special":"initial rating"}\t0\t\n';
{
  const { rows, skipped } = parseHistoryTsv(T1);
  ok(skipped === 1, 'one malformed line skipped'); ok(rows.length === 3, 'annulled dropped: ' + rows.length);
  ok(rows[0][4] === -1 && rows[1][4] === 0 && rows[2][4] === 1, 'sorted by time then game id');
  ok(rows[2][1] === 1500.12 && rows[2][2] === 80 && rows[2][3] === 1400, 'rounded');
  // 1.5.2: game id per row (same order) and the annulled ids
  const p = parseHistoryTsv(T1); assert.deepStrictEqual(p.ids, [0, 1, 3]); assert.deepStrictEqual(p.annulled, [2]); n += 2;
  const c = compactHistory(5, T1, 7); ok(c.v === 2 && c.f === 7 && c.n === 3 && c.g.join() === '0,1,3' && c.a.join() === '2', 'compact v2: ' + JSON.stringify(c));
}
assert.deepStrictEqual(parseHistoryTsv('').rows, []); n++;
assert.throws(() => parseHistoryTsv('<html>nope</html>'), /format/); n++;
assert.throws(() => parseHistoryTsv(null)); n++;

// --- 3. packing, lookup, distribution
const DAY = 86400, T0 = 1600000000;
function mk(id, spec) { // spec: [[dayOffset, rating, outcome, oppRating, handicap]]
  return OGS.packHistory(id, spec.map(([d, r, w, o, h]) => [T0 + d * DAY, r, 60, o || 0, w, h || 0]));
}
const A = mk(1, [[-400, 1500, -1], [-300, 1510, 1, 1500], [-10, 1520, 1, 1500], [100, 1600, 1, 1500]]);
ok(OGS.histIdxAt(A, T0 - 500 * DAY) === -1, 'before first row = no rating');
ok(OGS.histIdxAt(A, T0 - 300 * DAY) === 1, 'inclusive'); ok(OGS.histIdxAt(A, T0) === 2, 'step function'); ok(OGS.histIdxAt(A, T0 + 1e9) === 3, 'after last');
near(A.k[0], OGS.ratingToRank(1500), 1e-4, 'packed rank');
{
  const B = mk(2, [[-50, 700, -1], [50, 1000, 1, 900]]);
  const times = [T0 - 100 * DAY, T0, T0 + 60 * DAY];
  const d = OGS.rankDistribution([A, B], times, 42);
  ok(d.n[0] === 1 && d.n[1] === 2 && d.n[2] === 2, 'counts of players with a rating at each time');
  const bA = Math.floor(OGS.ratingToRank(1510)), bB = Math.floor(OGS.ratingToRank(700)), bB2 = Math.floor(OGS.ratingToRank(1000));
  ok(d.counts[0 * 42 + bA] === 1, 'A in its bin at t0-100'); ok(d.counts[1 * 42 + bB] === 1 && d.counts[1 * 42 + Math.floor(OGS.ratingToRank(1520))] === 1, 'B at -50 (rated 700)');
  ok(d.counts[2 * 42 + bB2] === 1, 'B moved up after its game');
  ok(d.med[1] >= OGS.ratingToRank(700) && d.med[1] <= OGS.ratingToRank(1520), 'median between');
  const tot = []; for (let t = 0; t < 3; t++) { let s = 0; for (let b = 0; b < 42; b++) s += d.counts[t * 42 + b]; tot.push(s); } assert.deepStrictEqual(tot, [1, 2, 2]); n++;
}
{ // columns: step function carries across empty columns, min/max inside a column
  const H = mk(3, [[0, 1000, -1], [10, 1200, 1, 1000], [10.5, 1100, 0, 1000], [30, 1300, 1, 1000]]);
  const c = OGS.rankColumns(H, T0 - 10 * DAY, T0 + 40 * DAY, 10); // 5-day columns
  ok(c.has[0] === 0 && c.has[1] === 1 && c.has[2] === 1, 'no data before the first game; a row exactly on a column edge belongs to the column that ends there');
  near(c.lo[2], OGS.ratingToRank(1000), 1e-3, 'column 2 carries the initial rating'); near(c.hi[2], OGS.ratingToRank(1000), 1e-3, 'flat');
  ok(c.hi[4] > OGS.ratingToRank(1190) && c.lo[4] < OGS.ratingToRank(1110), 'column with two games spans both');
  near(c.lo[5], OGS.ratingToRank(1100), 1e-3, 'carried'); ok(c.blo[5] < c.lo[5] && c.bhi[5] > c.hi[5], 'deviation band wraps the line');
}

// --- 4. neutral rank summary around a reference date
const TS = T0 * 1000, END = (T0 + 100 * DAY) * 1000;
const rk = r => OGS.ratingToRank(r);
{
  // games: before the window (day -100), inside the 60-day window (-40 lost, -10 won), after the start (+20 lost, +50 won, +90 lost)
  const H = mk(10, [[-400, 1500, -1], [-100, 1600, 1, 1500], [-40, 1550, 0, 1500], [-10, 1580, 1, 1500], [20, 1500, 0, 1500], [50, 1520, 1, 1500], [90, 1450, 0, 1500], [150, 1700, 1, 1500]]);
  const s = OGS.rankSummary(H, TS, END, null);
  near(s.kStart, rk(1580), 1e-3, 'rank at start = rating after the last game before it');
  near(s.kBefore, rk(1600), 1e-3, 'rank 60 days earlier (the -100 game is the last one before day -60)');
  near(s.changeBefore, rk(1580) - rk(1600), 1e-3, 'change before = start - before (negative = fell)');
  near(s.kEnd, rk(1450), 1e-3, 'rank at the end date ignores later games'); near(s.changeDuring, rk(1450) - rk(1580), 1e-3, 'change since start');
  ok(s.gn === 2 && s.gl === 1, 'window games/losses ' + s.gn + '/' + s.gl); ok(s.dn === 3 && s.dl === 2, 'games since start ' + s.dn + '/' + s.dl);
  const wide = OGS.rankSummary(H, TS, END, { windowDays: 150 }); ok(wide.gn === 3 && wide.gl === 1, 'window is configurable');
  const same = OGS.rankSummary(H, TS, TS, null); ok(same.kEnd === same.kStart && same.dn === 0, 'end = start: no change');
  const L = OGS.rankGames(H, TS, null); ok(L.length === 2 && L[0].won === false && L[1].won === true && Math.abs(L[0].before - rk(1600)) < 1e-3, 'game list for the drill-down');
}
{ // no rating yet at the start -> no row; new account: window-start rank unknown; initial-rating row is not a game
  ok(OGS.rankSummary(mk(15, [[5, 1500, -1]]), TS, END, null) === null, 'no rating at the start -> no row');
  const y = OGS.rankSummary(OGS.packHistory(14, [[T0 - 20 * DAY, 1500, 350, 0, -1, 0], [T0 - 10 * DAY, 1480, 200, 1500, 0, 0]]), TS, END, null);
  ok(y.kBefore === null && y.changeBefore === null && y.gn === 1 && y.gl === 1 && y.settling, 'young account: no earlier rank, initial row not counted as a game, provisional marker');
  const t = OGS.rankTable([mk(1, [[-100, 1500, -1], [-1, 1600, 1, 1500]]), mk(2, [[-100, 1500, -1], [-1, 1400, 0, 1500]]), mk(3, [[5, 1500, -1]])], TS, END, null);
  ok(t.rows.length === 2 && t.field.n === 2, 'table skips players without a rating'); ok(t.field.medianBefore !== null, 'median');
}
// 5. field-wide distribution is cheap
{
  const hs = []; for (let p = 0; p < 2300; p++) { const rows = [[-1500, 1000 + (p % 900), -1]]; for (let g = 0; g < 400; g++) rows.push([-1400 + g * 4, 1000 + (p % 900) + (g % 30), g % 3 ? 1 : 0, 1500]); hs.push(mk(p + 1, rows)); }
  let t = Date.now(); const times = []; for (let i = 0; i < 160; i++) times.push(T0 - 700 * DAY + i * 6 * DAY);
  const d = OGS.rankDistribution(hs, times); const t1 = Date.now() - t;
  t = Date.now(); const tb = OGS.rankTable(hs, TS, END, null); const t2 = Date.now() - t;
  console.log(`2300 players x 400 games: distribution over 160 dates ${t1} ms, rank table ${t2} ms`);
  ok(t1 < 1500 && t2 < 1500, 'fast');
}
console.log('ratings engine checks passed:', n);
