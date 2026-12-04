// 1.5.2: annulled games are left out of the upset stats only, using the marker from the rating-history crawl.
//   node tests/check-annulled.cjs     (no network: fixtures + synthetic marks; the real-data check is scratch/v152/verify.cjs)
const assert = require('assert'), fs = require('fs'), path = require('path');
let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); };
const eq = (a, b, m) => { n++; assert.deepStrictEqual(a, b, m); };
const OGS = require('../src/2_engine.js');
const fx = f => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8'));

(async () => {
  const v1 = OGS.slimGame(fx('game82734520-v1.json')), tm = OGS.slimGame(fx('game82734520-term.json'));
  const M = { tid: 135150, t: { ranked: true }, playersById: new Map() };
  const T = Math.floor(v1.ended / 1000);
  // no marks: v1 record decides; termination record has no marker (counts, as in 1.5.1)
  eq(OGS.annulledMark(M, v1), { annulled: false, src: 'game' }, 'v1 record: its own flag');
  eq(OGS.annulledMark(M, tm), { annulled: null, src: null }, 'term record without marks: no marker');
  ok(OGS.countsForUpsets(M, tm), 'no marker -> counts');
  eq(OGS.annulledMark(M, Object.assign({}, v1, { annulled: true })), { annulled: true, src: 'game' }, 'v1 annulled');
  // a pre-1.5.2 cached slim (no annulledKnown): annulled true is still a marker, false is not
  const old = Object.assign({}, v1); delete old.annulledKnown; delete old.ranked;
  eq(OGS.annulledMark(M, old).annulled, null, 'old slim, annulled false: no marker');
  eq(OGS.annulledMark(M, Object.assign({}, old, { annulled: true })).annulled, true, 'old slim, annulled true: marker');
  eq(OGS.annulledMark(M, Object.assign({}, tm, { ended: null })), { annulled: null, src: null }, 'open game: no marker');

  // marks from the crawl
  const b = tm.black.id, w = tm.white.id;
  OGS.setAnnulledMarks(M, { rated: [tm.id], annulled: [], cov: [] });
  eq(OGS.annulledMark(M, tm), { annulled: false, src: 'history' }, 'listed as rated -> not annulled');
  eq(OGS.annulledMark(M, Object.assign({}, v1, { annulled: true })), { annulled: true, src: 'game' }, "a v1 record's own flag wins over the history");
  OGS.setAnnulledMarks(M, { rated: [], annulled: [], cov: [[b, Math.floor(v1.ended / 1000) + 10, 0]] });
  eq(OGS.annulledMark(M, v1), { annulled: false, src: 'game' }, 'v1 record not annulled stays so even when absent from a history (OGS leaves some rated-era timeouts out)');
  OGS.setAnnulledMarks(M, { rated: [tm.id], annulled: [], cov: [] });
  OGS.setAnnulledMarks(M, { rated: [], annulled: [], cov: [[b, T + 10, 0]] });
  eq(OGS.annulledMark(M, tm), { annulled: true, src: 'history' }, 'absent from a covering history -> annulled');
  ok(!OGS.countsForUpsets(M, tm), 'annulled -> left out of upsets');
  OGS.setAnnulledMarks(M, { rated: [], annulled: [], cov: [[w, T - 10, 0]] });
  eq(OGS.annulledMark(M, tm).annulled, null, 'history fetched before the game ended (minus slack) does not cover it');
  OGS.setAnnulledMarks(M, { rated: [], annulled: [], cov: [[w, T + 10, T + 5]] });
  eq(OGS.annulledMark(M, tm).annulled, null, 'possibly capped history starting after the game does not cover it');
  OGS.setAnnulledMarks(M, { rated: [], annulled: [tm.id], cov: [] });
  eq(OGS.annulledMark(M, tm).annulled, true, 'a row OGS marked annulled');
  OGS.setAnnulledMarks(M, { rated: [], annulled: [], cov: [[b, T + 10, 0]] });
  eq(OGS.annulledMark(M, Object.assign({}, tm, { ranked: false })), { annulled: false, src: 'unranked' }, 'unranked game is never in a rating history');
  eq(OGS.annulledMark(Object.assign({}, M, { t: { ranked: false } }), tm), { annulled: false, src: 'unranked' }, 'unranked tournament');
  const ver = M.annVer; OGS.setAnnulledMarks(M, { rated: [], annulled: [], cov: [] }); ok(M.annVer === ver + 1, 'annVer bumps');

  // tally
  OGS.setAnnulledMarks(M, { rated: [1], annulled: [], cov: [[b, T + 10, 0]] });
  const games = [Object.assign({}, tm, { id: 1 }), Object.assign({}, tm, { id: 2 }), Object.assign({}, tm, { id: 3, black: { id: 77 } }),
    Object.assign({}, v1, { black: { id: 79 }, white: { id: 80 } })];
  // 1 rated (history), 2 absent from black's covering history (history, out), 3 neither player covered (unknown), v1 record flag (game)
  eq(OGS.annulledTally(M, games), { out: 1, unknown: 1, history: 2, game: 1, total: 4 }, 'tally');

  // pullAnnulledMarks: server endpoint next to the ratings list; failures leave the marks alone
  OGS.configure({ statusEndpoint: 'http://cache.test/api/tournaments/' });
  let asked = null;
  global.fetch = async u => { asked = u; return { ok: true, json: async () => ({ rated: [5], annulled: [6], cov: [[1, 2, 0]], players: { total: 3, withIds: 1, old: 1, none: 1 }, games: 9 }) }; };
  const M2 = { tid: 42, t: {} };
  ok(await OGS.pullAnnulledMarks(M2), 'pulled'); eq(asked, 'http://cache.test/api/tournaments/42/ratings/annulled', 'endpoint url');
  ok(M2.annMarks.rated.has(5) && M2.annMarks.annulled.has(6) && M2.annMarks.cov.get(1)[0] === 2 && M2.annMarks.players.withIds === 1, 'marks set');
  global.fetch = async () => ({ ok: false, status: 500 });
  ok(!(await OGS.pullAnnulledMarks(M2)) && M2.annMarks.rated.has(5), 'failure keeps the old marks');
  OGS.configure({ statusEndpoint: null });
  ok(!(await OGS.pullAnnulledMarks(M2)), 'browser-only mode: no endpoint');
  console.log('annulled marker checks passed:', n);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
