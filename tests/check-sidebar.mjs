// 1.6.0: the left-hand bar with favorites and recently viewed tournaments (localStorage), in headless Chrome.
//  A. cache-server mode under /ogs-stats/ behind a proxy that does what deploy/ogs-stats.apache.conf does (strips the prefix, sends
//     X-Forwarded-Prefix; real server, mock OGS): visits are recorded with name and id, most
//     recent first; star in the overview and in the bar; remove from recents; click an entry to open it; lists survive a reload;
//     collapse on wide screens (remembered); drawer on a narrow screen (opens, closes on pick / Escape / backdrop).
//  B. browser-only mode (file://, no server; OGS answered by a fetch stub in the page): the same recording and starring.
// Screenshots: node tests/check-sidebar.mjs --shots <dir>
import { spawn } from 'child_process'; import http from 'http';
import fs from 'fs'; import os from 'os'; import path from 'path'; import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..');
const shotsDir = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0, checks = 0; const ok = (c, m) => { checks++; if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
// mock OGS (api/v1 shapes): tournaments 7, 8, 9 with 4 games each (3 finished), 8 players
const MOCK = `function ogsMock(p) {
  const NAMES = { 7: 'Autumn Correspondence Cup 2026', 8: 'Beginner Ladder Swiss', 9: 'A Very Long Tournament Name That Goes On And On To Test Wrapping In The Bar' };
  const NOW = Date.now(), tc = { system: 'fischer', initial_time: 86400, time_increment: 43200, max_time: 172800, pause_on_weekends: false };
  const moves = n => Array.from({ length: n }, (_, i) => [(i * 7) % 19, (i * 11) % 19, 1000 * (i + 1)]);
  let m;
  if ((m = /^tournaments\\/(\\d+)$/.exec(p)) && NAMES[m[1]]) { const T = Number(m[1]); return { id: T, name: NAMES[T], tournament_type: 's_mcmahon', started: new Date(NOW - 20 * 86400e3).toISOString(), ended: null, active_round: 1, time_control_parameters: tc, settings: { num_rounds: 3 }, rounds: [], board_size: 19, rules: 'japanese', handicap: 0 }; }
  if ((m = /^tournaments\\/(\\d+)\\/rounds$/.exec(p)) && NAMES[m[1]]) { const T = Number(m[1]); return [{ round_number: 1, byes: [], matches: [1, 2, 3, 4].map(g => ({ black: T * 100 + 2 * g - 1, white: T * 100 + 2 * g, result: g < 4 ? (g % 2 ? 'B+R' : 'W+R') : '', gameid: T * 100 + g })) }]; }
  if ((m = /^tournaments\\/(\\d+)\\/players\\?page_size=100&page=1$/.exec(p)) && NAMES[m[1]]) { const T = Number(m[1]); return { count: 8, next: null, results: [1, 2, 3, 4, 5, 6, 7, 8].map(i => ({ player: { id: T * 100 + i, username: 'p' + (T * 100 + i), ranking: 15 + i, ratings: { overall: { deviation: 80 } } }, points: String(i % 3), rank: i, sos: '1', sodos: '1' })) }; }
  if ((m = /^games\\/(\\d+)$/.exec(p))) { const id = Number(m[1]), T = Math.floor(id / 100), g = id % 100, fin = g < 4; return { id, tournament_round: 1, started: new Date(NOW - 19 * 86400e3).toISOString(), ended: fin ? new Date(NOW - 10 * 86400e3).toISOString() : null, outcome: fin ? 'Resignation' : '', annulled: false, ranked: true, black_lost: fin ? g % 2 === 0 : true, white_lost: fin ? g % 2 === 1 : true, players: { black: { id: T * 100 + 2 * g - 1, username: 'p' + (T * 100 + 2 * g - 1) }, white: { id: T * 100 + 2 * g, username: 'p' + (T * 100 + 2 * g) } }, gamedata: { moves: moves(fin ? 120 : 40), phase: fin ? 'finished' : 'play', width: 19, height: 19, clock: fin ? undefined : { current_player: T * 100 + 7, last_move: NOW - 3600e3, expiration: NOW + 5 * 3600e3, black_time: { thinking_time: 50000 }, white_time: { thinking_time: 50000 } }, time_control: tc } }; }
  if ((m = /^players\\/(\\d+)\\/full$/.exec(p))) { const id = Number(m[1]); return { user: { id, username: 'p' + id, ranking: 16 }, active_games: [] }; }
  return null;
}`;
const stub = path.join(os.tmpdir(), 'sidebar-fetch-stub.js');
fs.writeFileSync(stub, `${MOCK}
global.fetch = async (u) => { u = String(u); const b = ogsMock(u.replace('https://online-go.com/api/v1/', ''));
  return b ? { status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify(b) } : { status: 404, ok: false, headers: { get: () => null }, text: async () => '{}' }; };`);
const port = 19100 + Math.floor(Math.random() * 60), dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidebar-'));
const server = spawn('node', ['-r', stub, path.join(root, 'server', 'server.js')], { env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), STATIC_DIR: root, OGS_GAME_API: 'v1' }, stdio: 'ignore' });
const cport = 9500 + Math.floor(Math.random() * 150), cdir = '/tmp/cdp-sidebar-' + cport; fs.rmSync(cdir, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', `--remote-debugging-port=${cport}`, '--window-size=1400,950', '--user-data-dir=' + cdir, 'about:blank'], { stdio: 'ignore' });
// the Apache snippet: /ogs-stats -> /ogs-stats/ (301); /ogs-stats/<x> -> server /<x> with X-Forwarded-Prefix, responses streamed (SSE)
const pport = port + 100;
const proxy = http.createServer((req, res) => {
  if (req.url === '/ogs-stats') { res.writeHead(301, { Location: '/ogs-stats/' }); return res.end(); }
  if (!req.url.startsWith('/ogs-stats/')) { res.writeHead(404); return res.end('not under /ogs-stats/'); }
  const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url.slice('/ogs-stats'.length), headers: Object.assign({}, req.headers, { 'x-forwarded-prefix': '/ogs-stats' }) }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on('error', () => { try { res.writeHead(502); res.end(); } catch (e) {} }); req.pipe(up);
}).listen(pport, '127.0.0.1');
let ws, id = 0; const pend = new Map(), jsErrors = [], reqs = [];
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r && r.result && r.result.value; };
const waitFor = async (expr, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return true; await sleep(150); } return false; };
const J = async e => JSON.parse(await ev(`JSON.stringify(${e})`));
const lists = () => J(`{ fav: [...document.querySelectorAll('#sideFav a[data-tour]')].map(a => Number(a.dataset.tour)), recent: [...document.querySelectorAll('#sideRecent a[data-tour]')].map(a => Number(a.dataset.tour)), recentNames: [...document.querySelectorAll('#sideRecent .side-nm')].map(x => x.textContent), cur: [...document.querySelectorAll('#side .side-item.cur a')].map(a => Number(a.dataset.tour)) }`);
const sideVisible = () => ev(`(() => { const r = document.getElementById('side').getBoundingClientRect(); return r.right > 20 && r.left >= -1; })()`);
const loaded = T => waitFor(`/^${T}$/.test(String((document.querySelector('#sec-overview .fav-big') || {}).dataset && document.querySelector('#sec-overview .fav-big').dataset.favBtn)) && !document.getElementById('loadPanel').offsetParent`, 30000);
async function shot(name, full) {
  if (!shotsDir) return; fs.mkdirSync(shotsDir, { recursive: true });
  const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!full });
  fs.writeFileSync(path.join(shotsDir, name), Buffer.from(s.data, 'base64')); console.log('screenshot', path.join(shotsDir, name));
}
async function navigate(url) { await send('Page.navigate', { url }); await sleep(400); }
try {
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/health`); break; } catch (e) { await sleep(100); } }
  // a proxy that forwards the full path (prefix kept, X-Forwarded-Prefix sent): the generic OGS proxy route works too (fixed in 1.6.0)
  const full = await fetch(`http://127.0.0.1:${port}/ogs-stats/api/v1/tournaments/7`, { headers: { 'X-Forwarded-Prefix': '/ogs-stats' } });
  ok(full.status === 200 && (await full.json()).id === 7, 'full-path forwarding: /ogs-stats/api/v1/... answered (' + full.status + ')');
  let wsUrl; for (let i = 0; i < 60 && !wsUrl; i++) { try { const t = (await (await fetch(`http://127.0.0.1:${cport}/json`)).json()).find(x => x.type === 'page'); if (t) wsUrl = t.webSocketDebuggerUrl; } catch (e) {} await sleep(250); }
  ws = new WebSocket(wsUrl); await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', m => { const j = JSON.parse(m.data); if (j.id && pend.has(j.id)) { pend.get(j.id)(j.result || j.error); pend.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') jsErrors.push(JSON.stringify(j.params.exceptionDetails).slice(0, 300));
    if (j.method === 'Network.requestWillBeSent') reqs.push(j.params.request.url); });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  const BASE = `http://127.0.0.1:${pport}/ogs-stats/`;

  const WIDE = { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false };
  await send('Emulation.setDeviceMetricsOverride', WIDE);
  // ---- A1. first visit: empty lists, bar shown on a wide screen
  await navigate(BASE);
  await waitFor(`!!document.getElementById('sideFav')`);
  let L = await lists();
  ok(L.fav.length === 0 && L.recent.length === 0 && /Star a tournament/.test(await ev(`document.getElementById('sideFav').innerText`)), 'empty lists with hints');
  ok(await sideVisible(), 'wide screen: the bar is shown by default');
  ok(await ev(`getComputedStyle(document.querySelector('.title-row .side-open')).display === 'none'`), 'wide screen, bar open: no open button in the header');
  ok(await ev(`document.querySelector('.container').getBoundingClientRect().left >= 260`), 'page content starts right of the bar (no overlap)');
  // ---- A2. load 7 then 8 by typing; recorded with names, most recent first
  await ev(`document.getElementById('tInput').value = '7'; document.getElementById('loadBtn').click(); 1`);
  ok(await loaded(7), 'tournament 7 loaded under /ogs-stats/ with the cache server');
  ok(reqs.some(u => u.includes('/ogs-stats/api/')) && !reqs.some(u => /127\.0\.0\.1:\d+\/api\//.test(u)), 'API calls stay under the /ogs-stats/ base path');
  L = await lists(); ok(JSON.stringify(L.recent) === '[7]' && L.recentNames[0] === 'Autumn Correspondence Cup 2026' && JSON.stringify(L.cur) === '[7]', 'visit recorded with name; current entry marked: ' + JSON.stringify(L));
  await ev(`document.getElementById('tInput').value = 'https://online-go.com/tournament/8'; document.getElementById('loadBtn').click(); 1`);
  ok(await loaded(8), 'tournament 8 loaded');
  await ev(`location.hash = '#9'; 1`); ok(await loaded(9), 'tournament 9 loaded via the address (#9)');
  L = await lists(); ok(JSON.stringify(L.recent) === '[9,8,7]', 'most recent first: ' + JSON.stringify(L.recent));
  // ---- A3. star in the overview, and from a recent entry
  await ev(`document.querySelector('#sec-overview .fav-big').click(); 1`);
  ok(await ev(`document.querySelector('#sec-overview .fav-big').getAttribute('aria-pressed') === 'true' && /★/.test(document.querySelector('#sec-overview .fav-big').textContent)`), 'overview star toggles on');
  await ev(`document.querySelector('#sideRecent [data-fav-btn="7"]').click(); 1`);
  L = await lists(); ok(JSON.stringify(L.fav) === '[7,9]', 'favorites: newest star first: ' + JSON.stringify(L.fav));
  ok(await ev(`document.querySelector('#sideRecent [data-fav-btn="7"]').classList.contains('on')`), 'recent entry shows the filled star');
  // ---- A4. click an entry: opens that tournament, keeps the hash in step
  await ev(`document.querySelector('#sideFav a[data-tour="7"]').click(); 1`);
  ok(await loaded(7), 'clicking a favorite opens it'); ok(await ev(`location.hash === '#7' && location.pathname === '/ogs-stats/'`), 'address is /ogs-stats/#7');
  L = await lists(); ok(JSON.stringify(L.recent) === '[7,9,8]' && JSON.stringify(L.cur) === '[7,7]', 'recents reordered, current marked in both lists');
  await shot('sidebar-desktop.png');
  // ---- A5. remove a recent; unstar; reload keeps everything
  await ev(`document.querySelector('#sideRecent [data-recent-rm="8"]').click(); 1`);
  L = await lists(); ok(JSON.stringify(L.recent) === '[7,9]', 'removed from recents');
  await ev(`document.querySelector('#sideFav [data-fav-btn="9"]').click(); 1`);
  L = await lists(); ok(JSON.stringify(L.fav) === '[7]', 'unstarred from the bar');
  await navigate(BASE + '#7'); await loaded(7);
  L = await lists(); ok(JSON.stringify(L.fav) === '[7]' && JSON.stringify(L.recent) === '[7,9]', 'lists survive a reload (localStorage)');
  const stored = await J(`JSON.parse(localStorage.getItem('ogs-stats:tournaments:v1'))`);
  ok(stored.v === 1 && stored.fav[0].name === 'Autumn Correspondence Cup 2026', 'stored in localStorage, not on the server');
  ok(!fs.readdirSync(path.join(dataDir, 'kv')).some(f => /fav|recent|tournaments_v1/i.test(f)), 'nothing about favorites in the server cache');
  // ---- A6. collapse on a wide screen (remembered), open again
  await ev(`document.querySelector('#side [data-side-close]').click(); 1`); await sleep(300);
  ok(!(await sideVisible()) && await ev(`getComputedStyle(document.querySelector('.title-row .side-open')).display !== 'none' && document.querySelector('.container').getBoundingClientRect().left < 200`), 'collapsed: bar hidden, header button shown, page uses the full width');
  await shot('sidebar-desktop-collapsed.png');
  await navigate(BASE + '#7'); await loaded(7); await sleep(300);
  ok(!(await sideVisible()), 'collapsed state remembered after reload');
  await ev(`document.querySelector('.title-row .side-open').click(); 1`); await sleep(300);
  ok(await sideVisible(), 'header button opens it again');
  // ---- A7. narrow screen: drawer
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(400);
  ok(!(await sideVisible()) && await ev(`getComputedStyle(document.querySelector('.title-row .side-open')).display !== 'none'`), 'narrow: bar hidden, open button in the header');
  ok(await ev(`document.querySelector('.container').getBoundingClientRect().left < 5`), 'narrow: page uses the full width');
  await shot('sidebar-narrow-closed.png');
  await ev(`document.querySelector('.title-row .side-open').click(); 1`); await sleep(350);
  ok(await sideVisible() && await ev(`getComputedStyle(document.querySelector('.side-backdrop')).display === 'block'`), 'narrow: drawer opens over the page with a backdrop');
  await shot('sidebar-narrow-open.png');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(350); ok(!(await sideVisible()), 'Escape closes the drawer');
  await ev(`document.querySelector('.title-row .side-open').click(); 1`); await sleep(350);
  await ev(`document.querySelector('.side-backdrop').click(); 1`); await sleep(350); ok(!(await sideVisible()), 'tapping the backdrop closes it');
  await ev(`window.scrollTo(0, 600); 1`); await sleep(200);
  ok(await ev(`(() => { const a = document.querySelector('.nav .nav-side'); const r = a.getBoundingClientRect(); return getComputedStyle(a).display !== 'none' && r.top >= 0 && r.top < 80; })()`), 'narrow, scrolled down: the sticky section menu has a Tournaments button');
  await ev(`document.querySelector('.nav .nav-side').click(); 1`); await sleep(350);
  await ev(`document.querySelector('#sideRecent a[data-tour="9"]').click(); 1`);
  ok(await loaded(9), 'picking from the drawer opens the tournament'); await sleep(300);
  ok(!(await sideVisible()), 'and closes the drawer');
  ok(await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`), 'narrow: no sideways scrolling');
  await send('Emulation.setDeviceMetricsOverride', WIDE); await sleep(300);
  ok(await sideVisible(), 'back to wide: bar shown again (not collapsed)');

  // ---- B. browser-only mode: file:// page, no cache server; OGS answered in the page
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `${MOCK}
    window.__ogsReq = []; const realFetch = window.fetch;
    window.fetch = async (u, o) => { u = String(u && u.url || u); window.__ogsReq.push(u);
      if (u.startsWith('https://online-go.com/api/v1/')) { const b = ogsMock(u.replace('https://online-go.com/api/v1/', '')); return new Response(JSON.stringify(b || {}), { status: b ? 200 : 404, headers: { 'Content-Type': 'application/json' } }); }
      if (u.startsWith('https://online-go.com/')) return new Response('{}', { status: 404 });
      if (/api\\/health/.test(u)) throw new TypeError('Failed to fetch');
      return realFetch(u, o); };` });
  const fileUrl = 'file://' + path.join(root, 'ogs-tournament-stats.html');
  await navigate(fileUrl + '#8'); ok(await loaded(8), 'browser-only (file://): tournament 8 loads from the in-page OGS stub');
  ok(await ev(`!window.__ogsReq.some(u => /\\/api\\/(tournaments|ogs)\\//.test(u) && !u.startsWith('https://online-go.com/'))`), 'browser-only: no cache-server requests');
  L = await lists(); ok(L.recent[0] === 8 && /Beginner Ladder Swiss/.test(L.recentNames[0]), 'browser-only: visit recorded: ' + JSON.stringify(L.recent));
  await ev(`document.querySelector('#sec-overview .fav-big').click(); 1`); L = await lists(); ok(L.fav.includes(8), 'browser-only: star works');
  await navigate(fileUrl + '#8'); await loaded(8); L = await lists(); ok(L.fav.includes(8) && L.recent[0] === 8, 'browser-only: kept across a reload');
  ok(jsErrors.length === 0, 'no JavaScript errors' + (jsErrors.length ? ': ' + jsErrors[0] : ''));
} finally { try { ws.close(); } catch (e) {} chrome.kill('SIGKILL'); server.kill('SIGTERM'); proxy.close(); }
console.log(`${checks - fails}/${checks} checks passed`);
process.exit(fails ? 1 : 0);
