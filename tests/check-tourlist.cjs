// 1.6.0: favorites & recently viewed tournaments, kept in the browser (localStorage). Storage logic only; the browser check is
// tests/check-sidebar.mjs.   node tests/check-tourlist.cjs
const assert = require('assert');
const OGS = require('../src/2_engine.js');
let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); };
const eq = (a, b, m) => { n++; assert.deepStrictEqual(a, b, m); };
function mkStorage(opts = {}) {
  const m = new Map(); let writes = 0;
  return { m, get writes() { return writes; },
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (opts.refuse || (opts.quotaAfter != null && writes >= opts.quotaAfter && !k.endsWith(':probe'))) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; } writes++; m.set(k, String(v)); },
    removeItem: k => m.delete(k) };
}
let t = 1000; const now = () => ++t;
const ids = d => d.map(x => x.id);

// 1. recents: most recent first, de-duplicated, capped at 15, names refreshed
{
  const st = mkStorage(), L = OGS.createTourList(st, { now });
  ok(L.persistent(), 'localStorage used');
  eq(L.get(), { v: 1, fav: [], recent: [], collapsed: false }, 'empty start');
  L.visit({ id: 7, name: 'Alpha' }); L.visit({ id: 8, name: 'Beta' }); L.visit({ id: 7, name: 'Alpha (renamed)' });
  eq(ids(L.get().recent), [7, 8], 'revisit moves to the front, no duplicate');
  eq(L.get().recent[0].name, 'Alpha (renamed)', 'name refreshed on visit');
  for (let i = 100; i < 120; i++) L.visit({ id: i, name: 'T' + i });
  eq(L.get().recent.length, OGS.RECENT_MAX, 'capped at ' + OGS.RECENT_MAX); eq(L.get().recent[0].id, 119, 'newest first');
  ok(!ids(L.get().recent).includes(7), 'oldest fall off');
  L.removeRecent(119); ok(!ids(L.get().recent).includes(119) && L.get().recent.length === 14, 'remove one');
  L.visit({ id: 'abc', name: 'bad' }); L.visit({ id: -3 }); L.visit(null); eq(L.get().recent.length, 14, 'invalid ids ignored');
  L.visit({ id: '135150', name: 'From a string id' }); eq(L.get().recent[0].id, 135150, 'numeric string id accepted');
  const raw = JSON.parse(st.getItem(OGS.TOURLIST_KEY)); ok(raw.v === 1 && Array.isArray(raw.recent), 'stored under ' + OGS.TOURLIST_KEY);
}
// 2. favorites: toggle, persist until unstarred, name from recents, survive recents eviction, renamed on visit
{
  const st = mkStorage(), L = OGS.createTourList(st, { now });
  L.visit({ id: 59567, name: 'Through the Years' });
  L.toggleFav({ id: 59567 }); ok(L.isFav(59567) && L.get().fav[0].name === 'Through the Years', 'star without a name takes it from recents');
  L.toggleFav({ id: 135150, name: 'Big one' }); eq(ids(L.get().fav), [135150, 59567], 'newest star first');
  for (let i = 1; i <= 20; i++) L.visit({ id: i, name: 'T' + i });
  ok(L.isFav(59567) && !ids(L.get().recent).includes(59567), 'a favorite stays when it drops out of recents');
  L.visit({ id: 135150, name: 'Big one, new name' }); eq(L.get().fav.find(x => x.id === 135150).name, 'Big one, new name', 'favorite renamed on visit');
  L.toggleFav({ id: 135150 }); ok(!L.isFav(135150) && L.isFav(59567), 'unstar');
  L.setFav({ id: 59567, name: 'x' }, true); eq(L.get().fav.length, 1, 'setFav on an existing favorite does not duplicate');
  // a second instance (another tab / a reload) sees the same lists
  const L2 = OGS.createTourList(st, { now }); ok(L2.isFav(59567) && L2.get().recent.length === 15, 'persisted across instances');
  L2.setCollapsed(true); ok(L.get().collapsed === true, 'collapsed flag shared');
  L.clear(); eq(L2.get(), { v: 1, fav: [], recent: [], collapsed: false }, 'clear');
}
// 3. hostile or broken storage contents are cleaned, not trusted
{
  const st = mkStorage();
  st.setItem(OGS.TOURLIST_KEY, '{not json'); let L = OGS.createTourList(st, { now }); eq(L.get().recent, [], 'bad JSON -> empty');
  st.setItem(OGS.TOURLIST_KEY, JSON.stringify({ v: 1, fav: [{ id: 5, name: '<img src=x onerror=alert(1)>' }, { id: 5, name: 'dup' }, { id: 'x' }, 7, null],
    recent: Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: ' a \n  b ', at: 'nope' })), collapsed: 'yes' }));
  L = OGS.createTourList(st, { now }); const d = L.get();
  eq(ids(d.fav), [5], 'fav: duplicates and junk dropped'); eq(d.fav[0].name, '<img src=x onerror=alert(1)>', 'name kept as text (the UI escapes it)');
  eq(d.recent.length, 15, 'recent capped when read'); eq(d.recent[0].name, 'a b', 'whitespace collapsed'); eq(d.recent[0].at, 0, 'bad time -> 0'); eq(d.collapsed, true, 'truthy collapsed');
  L.visit({ id: 9, name: 'x'.repeat(500) }); ok(L.get().recent[0].name.length === 200 && L.get().recent[0].name.endsWith('…'), 'long names cut to 200');
}
// 4. no localStorage / refused writes / quota: in-memory for this page, no throw
{
  let L = OGS.createTourList(null, { now }); L.visit({ id: 1, name: 'a' }); L.toggleFav({ id: 1 });
  ok(!L.persistent() && L.isFav(1) && L.get().recent.length === 1, 'no storage -> memory');
  L = OGS.createTourList(mkStorage({ refuse: true }), { now }); L.visit({ id: 2, name: 'b' }); ok(!L.persistent() && L.get().recent[0].id === 2, 'refusing storage -> memory');
  const throwing = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('SecurityError'); }, removeItem() {} };
  L = OGS.createTourList(throwing, { now }); L.visit({ id: 3, name: 'c' }); ok(L.get().recent[0].id === 3, 'throwing storage -> memory');
  const q = mkStorage({ quotaAfter: 1 }); L = OGS.createTourList(q, { now }); L.visit({ id: 4, name: 'd' }); L.visit({ id: 5, name: 'e' });
  ok(!L.persistent() && ids(L.get().recent).join() === '5,4', 'quota hit mid-session -> keeps working in memory');
}
console.log('tournament list checks passed:', n);
