// Validate rating <-> rank against what OGS itself returns, and against OGS's own labels.
//   node tests/check-rankformula.cjs          (needs no network; live parts run only if the optional cached files exist)
//  1. tests/fixtures/ogs-rank-samples.json: public (rating, ranking) pairs from the OGS API (/players/<id>/full and the players list)
//     -> the API `ranking` is exactly boundedRank(ratingToRank(rating)), i.e. the formula clamped to [5, 38] (OGS rank_utils.ts MinRank/MaxRank)
//  2. optionally the cached players pages of tournament 59567 (/tmp/perf59567), same comparison
//  3. inverse round trip rating -> rank -> rating and rank -> rating -> rank
//  4. labels: whole ranks 0..38 and boundaries, compared with a line-for-line port of OGS rankString
const fs = require('fs'), path = require('path'), assert = require('assert');
const OGS = require('../src/2_engine.js');
let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); };
// 1
const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'ogs-rank-samples.json'), 'utf8')).rows;
let maxFx = 0, nClamp = 0, lo = 1e9, hi = -1e9;
console.log('rating     formula(unclamped)  OGS ranking   |bounded-ranking|   OGS label');
for (const [src, r, dev, ranking, pro] of fx) {
  const k = OGS.ratingToRank(r), b = OGS.boundedRank(k), d = Math.abs(b - ranking);
  maxFx = Math.max(maxFx, d); if (k < 5 || k > 38) nClamp++; lo = Math.min(lo, r); hi = Math.max(hi, r);
  if (src === 'full' || k < 5 || k > 38) console.log(String(r.toFixed(2)).padStart(8), String(k.toFixed(4)).padStart(14), String(ranking.toFixed(4)).padStart(14), d.toExponential(1).padStart(14), OGS.rankLabel(ranking).padStart(14));
  if (k >= 5 && k <= 38) ok(Math.abs(OGS.rankToRating(ranking) - r) / r < 1e-9, 'inverse reproduces the rating');
  ok(!pro, 'no pro accounts in the sample (their ranking field is on a different scale)');
}
ok(fx.length >= 40 && maxFx < 1e-9 && nClamp >= 5, `fixture: ${fx.length} players, max |diff| ${maxFx}, ${nClamp} outside 5..38`);
console.log(`fixture: ${fx.length} players, ratings ${lo.toFixed(0)}..${hi.toFixed(0)}, max |boundedRank(formula) - ranking| = ${maxFx.toExponential(1)}, ${nClamp} of them beyond 25k/9d (clamped in the API)`);
// 2 (optional)
const dir = '/tmp/perf59567/data/kv';
if (fs.existsSync(dir)) {
  let tot = 0, exact = 0, clamped = 0, maxT = 0; const seen = new Set();
  for (const f of fs.readdirSync(dir)) if (/^p_59567_\d+\.json$/.test(f)) for (const x of JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).d.results) {
    const p = x.player; if (seen.has(p.id)) continue; seen.add(p.id); const k = OGS.ratingToRank(p.ratings.overall.rating); tot++;
    const d = Math.abs(OGS.boundedRank(k) - p.ranking); maxT = Math.max(maxT, d); ok(d < 1e-9, 'tournament player'); if (k < 5 || k > 38) clamped++; else exact++;
  }
  console.log(`tournament 59567 (cached): ${tot} players, ${exact} unclamped + ${clamped} clamped, max |diff| ${maxT.toExponential(1)}`);
}
// 3
let worst = 0;
for (let r = 100; r <= 6000; r += 0.37) { const back = OGS.rankToRating(OGS.ratingToRank(r)); worst = Math.max(worst, Math.abs(back - r) / r); }
let worstK = 0; for (let k = -38; k <= 56; k += 0.013) worstK = Math.max(worstK, Math.abs(OGS.ratingToRank(OGS.rankToRating(k)) - k));
ok(worst < 1e-12 && worstK < 1e-9, 'round trip'); console.log(`round trip: rating->rank->rating worst relative error ${worst.toExponential(1)}; rank->rating->rank worst abs error ${worstK.toExponential(1)}`);
ok(OGS.ratingToRank(50) === OGS.ratingToRank(100) && OGS.ratingToRank(9000) === OGS.ratingToRank(6000), 'clamped outside 100..6000 (so not invertible there)');
ok(Math.abs(OGS.rankToRating(5) - 651.57) < 0.01 && Math.abs(OGS.rankToRating(38) - 2710.44) < 0.01, 'rating limits of the API clamp');
// 4: OGS rankString, ported line for line
function ogsRankString(r, tenths) {
  if (r < 30) { r = tenths ? (Math.ceil((30 - r) * 10) / 10).toFixed(1) : Math.ceil(30 - r); return r + 'k'; }
  r = tenths ? (Math.floor((r - 29) * 10) / 10).toFixed(1) : Math.floor(r - 29); return r + 'd';
}
let labels = 0;
for (let k = -2; k <= 41; k += 0.05) { k = Math.round(k * 100) / 100; ok(OGS.rankTenths(k) === ogsRankString(k, true), 'tenths ' + k); if (k % 1 !== 0) { ok(OGS.rankLabel(k) === ogsRankString(k, false), 'label ' + k + ' ' + OGS.rankLabel(k) + ' vs ' + ogsRankString(k, false)); labels++; } }
const L = k => OGS.rankLabel(k);
assert.deepStrictEqual([L(0.5), L(1.5), L(23.5), L(28.5), L(29.5), L(30.5), L(31.5), L(36.5), L(37.5)], ['30k', '29k', '7k', '2k', '1k', '1d', '2d', '7d', '8d']); n++;
assert.deepStrictEqual([L(29.999), L(30), L(30.001)], ['1k', '1d', '1d']); n++; // boundary at 1d
assert.deepStrictEqual([OGS.rankTenths(29.5), OGS.rankTenths(30), OGS.rankTenths(18.97), OGS.rankTenths(25.8)], ['0.5k', '1.0d', '11.1k', '4.2k']); n++;
// the API's own ranking values labelled: ranking < 30 -> (30 - ranking)k, >= 30 -> (ranking - 29)d
for (const [, , , ranking] of fx) { const e = ranking < 30 ? Math.ceil(30 - ranking) + 'k' : Math.floor(ranking - 29) + 'd'; ok(L(ranking) === e, 'label of API ranking ' + ranking); }
const bar = k => `${L(k)} = rating ${OGS.rankToRating(k).toFixed(0)}`;
console.log('thresholds (rank value -> label -> rating):', [5, 24, 28, 29, 30, 38].map(k => `${k}: ${bar(k)}`).join(' | '));
console.log('rank_formula checks passed:', n, '| labels compared with OGS rankString:', labels);
