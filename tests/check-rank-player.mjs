// Rank history of ONE player lives in the Player view (v1.4.3); the Rank history card keeps only the field-wide history.
// Real server on a mock OGS (fetch stub, with a rating-history route that logs its requests), headless Chrome:
//   - the rank card has no player search/list/table/plot;
//   - nothing is fetched until a player is picked, then exactly that player's history is fetched (even though the full crawl was never started);
//   - the Player view shows a loading note, then the plot (canvas drawn) with the 5-figure summary; clicking a name in the standings selects it;
//   - another player = one more request, going back = none (cached in the page);
//   - the server endpoint refuses ids that are not in the tournament;
//   - the full crawl then fills the field card (heat map) without disturbing the player's plot;
//   - the scroll position of the list inside the Player view survives redraws (keepView);
//   - without the cache server the Player view shows the 'needs the cache server' message.
// Screenshots: node tests/check-rank-player.mjs --shots <dir>
import { spawn } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path'; import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..');
const shotsDir = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0, checks = 0; const ok = (c, m) => { checks++; if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
const stub = path.join(os.tmpdir(), 'rankplayer-fetch-stub.js');
fs.writeFileSync(stub, `global.fetch = async (u) => { u = String(u); const p = u.replace('https://online-go.com/api/v1/', '');
  const j = b => ({ status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify(b) });
  const NOW = Date.now(), tc = { system: 'fischer', initial_time: 86400, time_increment: 43200, max_time: 172800, pause_on_weekends: false };
  const clock = (b, w) => ({ current_player: b, last_move: NOW - 3600e3, expiration: NOW + 5 * 3600e3, black_time: { thinking_time: 50000 }, white_time: { thinking_time: 50000 }, black_player_id: b, white_player_id: w });
  const finished = g => g <= 30;
  const moves = n => Array.from({ length: n }, (_, i) => [(i * 7) % 19, (i * 11) % 19, 1000 * (i + 1)]);
  if (p === 'tournaments/7') return j({ id: 7, name: 'Scroll fixture', tournament_type: 's_mcmahon', started: new Date(NOW - 20 * 86400e3).toISOString(), ended: null, active_round: 1, time_control_parameters: tc, settings: { num_rounds: 3 }, rounds: [], board_size: 19, rules: 'japanese', handicap: 0 });
  if (p === 'tournaments/7/rounds') return j([{ round_number: 1, byes: [], matches: Array.from({ length: 52 }, (_, i) => { const g = i + 1; return { black: 2 * g - 1, white: 2 * g, result: finished(g) ? (g % 2 ? 'B+R' : 'W+12.5') : '', gameid: g }; }) }]);
  let m;
  if ((m = /^tournaments\\/7\\/players\\?page_size=100&page=(\\d+)$/.exec(p))) { const pg = Number(m[1]); const ids = Array.from({ length: 104 }, (_, i) => i + 1).slice((pg - 1) * 100, pg * 100); return j({ count: 104, next: null, results: ids.map(id => ({ player: { id, username: 'player' + id, ranking: 15 + (id % 12), ratings: { overall: { deviation: 80 } } }, points: String(id % 5), rank: id, sos: String(id % 7), sodos: '1' })) }); }
  if ((m = /^games\\/(\\d+)$/.exec(p))) { const g = Number(m[1]), fin = finished(g); return j({ id: g, tournament_round: 1, started: new Date(NOW - 19 * 86400e3).toISOString(), ended: fin ? new Date(NOW - (19 - g % 10) * 86400e3).toISOString() : null, outcome: fin ? 'Resignation' : '', black_lost: fin ? g % 2 === 0 : undefined, white_lost: fin ? g % 2 === 1 : undefined, players: { black: { id: 2 * g - 1, username: 'player' + (2 * g - 1) }, white: { id: 2 * g, username: 'player' + 2 * g } }, gamedata: { moves: moves(fin ? 120 : 40 + g), phase: fin ? 'finished' : 'play', width: 19, height: 19, clock: fin ? undefined : clock(2 * g - 1, 2 * g), time_control: tc } }); }
  if ((m = /^players\\/(\\d+)\\/full$/.exec(p))) { const id = Number(m[1]), g = Math.ceil(id / 2); return j({ user: { id, username: 'player' + id, ranking: 15 + (id % 12) }, active_games: finished(g) ? [] : [{ id: g, json: { tournament_id: 7, tournament_round: 1, black_player_id: 2 * g - 1, white_player_id: 2 * g, players: { black: { username: 'player' + (2 * g - 1) }, white: { username: 'player' + 2 * g } }, moves: moves(40 + g), phase: 'play', width: 19, height: 19, start_time: Math.floor((NOW - 19 * 86400e3) / 1000), clock: clock(2 * g - 1, 2 * g), time_control: tc } }] }); }
  if ((m = /termination-api\\/player\\/(\\d+)\\/v5-rating-history/.exec(u))) { const id = Number(m[1]); require('fs').appendFileSync(process.env.HISTLOG, id + '\\n'); await new Promise(r => setTimeout(r, 700));
    const rows = ['ended\\tgame_id\\tplayed_black\\thandicap\\trating\\tdeviation\\tvolatility\\topponent_id\\topponent_rating\\topponent_deviation\\toutcome\\textra\\tannulled\\tresult'];
    for (let i = 60; i >= 1; i--) { const t = Math.floor((NOW - (i * 1.5) * 86400e3) / 1000), r = 1500 + id * 5 + Math.round(40 * Math.sin(i / 5 + id)), win = (i + id) % 3 !== 0; rows.push([t, 9000 + i, 1, 0, r + '.5', 90 - (i % 20), 0.06, 5, r - 30, 80, win ? 1 : 0, 'null', 0, 'Resignation'].join('\\t')); }
    return { status: 200, ok: true, headers: { get: () => null }, text: async () => rows.join('\\n') + '\\n' }; }
  return { status: 404, ok: false, headers: { get: () => null }, text: async () => '{}' }; };`);
const port = 18990 + Math.floor(Math.random() * 40), dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rankplayer-')), histLog = path.join(dataDir, 'hist.log');
fs.writeFileSync(histLog, '');
const reqs = () => fs.readFileSync(histLog, 'utf8').split('\n').filter(Boolean).map(Number);
const server = spawn('node', ['-r', stub, path.join(root, 'server', 'server.js')], { env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), STATIC_DIR: root, HISTLOG: histLog, OGS_GAME_API: 'v1' /* the stub serves api/v1 game records */ }, stdio: 'ignore' });
const cport = 9900 + Math.floor(Math.random() * 90), cdir = '/tmp/cdp-rankplayer-' + cport; fs.rmSync(cdir, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cport}`, '--window-size=1280,1000', '--user-data-dir=' + cdir, 'about:blank'], { stdio: 'ignore' });
let ws, id = 0; const pend = new Map(), jsErrors = [];
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r && r.result && r.result.value; };
const waitFor = async (expr, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return true; await sleep(150); } return false; };
async function shot(sel, name, pad = 8) {
  if (!shotsDir) return; fs.mkdirSync(shotsDir, { recursive: true });
  await ev(`document.querySelector('.nav').style.position = 'static'; 1`); // the sticky menu would cover the card's title in a full-page clip
  const rect = JSON.parse(await ev(`JSON.stringify((() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x, y: r.y + window.scrollY, w: r.width, h: r.height }; })())`));
  const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: Math.max(0, rect.x - pad), y: Math.max(0, rect.y - pad), width: rect.w + 2 * pad, height: rect.h + 2 * pad, scale: 1 } });
  fs.writeFileSync(path.join(shotsDir, name), Buffer.from(s.data, 'base64')); console.log('screenshot', path.join(shotsDir, name));
}
try {
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/health`); break; } catch (e) { await sleep(100); } }
  let wsUrl; for (let i = 0; i < 60 && !wsUrl; i++) { try { const t = (await (await fetch(`http://127.0.0.1:${cport}/json`)).json()).find(x => x.type === 'page'); if (t) wsUrl = t.webSocketDebuggerUrl; } catch (e) {} await sleep(250); }
  ws = new WebSocket(wsUrl); await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', m => { const j = JSON.parse(m.data); if (j.id && pend.has(j.id)) { pend.get(j.id)(j.result || j.error); pend.delete(j.id); } if (j.method === 'Runtime.exceptionThrown') jsErrors.push(JSON.stringify(j.params.exceptionDetails).slice(0, 300)); });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/#7` });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/#7` });
  const ready = await waitFor(`!!(typeof OGS !== "undefined" && OGS.ui && document.querySelector('#sec-standings tbody tr') && document.querySelector('#sec-rank #rkStatus') && document.querySelector('#sec-rank #rkStatus').innerText.length > 5)`, 120000);
  ok(ready, 'tournament loaded; Rank history card present');
  // ---- 1. the rank card has no per-player UI
  const card = JSON.parse(await ev(`JSON.stringify({ search: !!document.querySelector('#sec-rank input.search-box'), tbl: !!document.querySelector('#sec-rank table'), plot: !!document.querySelector('#sec-rank #rkPlot'), chips: document.querySelectorAll('#sec-rank [data-rkp]').length, h3: [...document.querySelectorAll('#sec-rank h3')].map(h => h.textContent) })`));
  ok(!card.search && !card.tbl && !card.plot && card.chips === 0, 'rank card: no player search box, no player table, no per-player plot ' + JSON.stringify(card));
  ok(card.h3.length === 0 || card.h3.every(t => !/One player|Ranks around/i.test(t)), 'rank card has no per-player section headings: ' + JSON.stringify(card.h3));
  ok(reqs().length === 0, 'no rating history requested before a player is picked');
  // ---- 2. pick a player by clicking a name in the standings
  await ev(`document.querySelector('#standTable tr[data-player="3"]').click(); 1`);
  const sawLoading = await waitFor(`/Loading .*rating history/i.test((document.getElementById('rkPStatus') || {}).innerText || '')`, 3000);
  ok(sawLoading, 'Player view shows a loading note while the single history is fetched');
  const plotted = await waitFor(`(() => { const b = document.getElementById('rkPBody'); const c = document.getElementById('rkPlot'); if (!b || b.classList.contains('hidden') || !c) return false; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4 * 7) if (d[i] > 0) n++; return n > 500; })()`, 15000);
  ok(plotted, 'rank plot canvas is drawn in the Player view');
  ok(await ev(`document.getElementById('sec-player').contains(document.getElementById('rkPlot'))`), 'the plot is inside the Player view');
  ok(JSON.stringify(reqs()) === '[3]', 'exactly player 3\'s history was requested (full crawl never started): ' + JSON.stringify(reqs()));
  const sum = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('#rkPSum .stat')].map(s => s.innerText.replace(/\\s+/g, ' ')))`));
  ok(sum.length === 5 && /Rank at the start/.test(sum[0]) && /earlier/.test(sum[1]) && /Latest rank/.test(sum[2]) && /Games before/.test(sum[3]) && /Games since/.test(sum[4]), 'summary: rank at start, before, latest, games before/since: ' + JSON.stringify(sum));
  ok(/\d+ \(\d+ lost\)/.test(sum[3]) && /\d+ \(\d+ lost\)/.test(sum[4]), 'games and losses shown');
  ok(await ev(`document.querySelectorAll('#rkDrill tbody tr').length > 3`), 'rated games of the window before the start are listed under the plot');
  const st1 = JSON.parse(await (await fetch(`http://127.0.0.1:${port}/api/tournaments/7/ratings/status`)).text());
  ok(st1.state !== 'running' && st1.have === 0, 'the full crawl did not start by itself: ' + JSON.stringify(st1));
  ok(await ev(`document.getElementById('rkBody').classList.contains('hidden')`), 'field card stays empty (one player is not "the field")');
  await shot('#sec-player', 'player-rank-plot.png');
  // plot range chips
  await ev(`document.querySelector('[data-rkprange="1y"]').click(); 1`); await sleep(300);
  ok(await ev(`document.querySelector('[data-rkprange="1y"]').classList.contains('active')`), 'plot range chips work in the Player view');
  await ev(`document.querySelector('[data-rkprange="t"]').click(); 1`);
  // ---- 3. another player; back again
  await ev(`document.querySelector('#standTable tr[data-player="5"]').click(); 1`);
  await waitFor(`/player5/.test(document.querySelector('#sec-player h2').innerText) && document.getElementById('rkPBody') && !document.getElementById('rkPBody').classList.contains('hidden')`, 15000);
  ok(JSON.stringify(reqs()) === '[3,5]', 'second player: one more request: ' + JSON.stringify(reqs()));
  await ev(`document.querySelector('#standTable tr[data-player="3"]').click(); 1`);
  await sleep(600);
  ok(await ev(`!document.getElementById('rkPBody').classList.contains('hidden')`) && JSON.stringify(reqs()) === '[3,5]', 'going back to player 3: shown at once from the page cache, no new request');
  // ---- 3b. (1.5.2) annulled markers: the stub histories list no tournament game (ids 9000+), so every finished game of a fetched player is
  //      "absent from a history that covers it" = annulled, and drops out of the upset stats only
  const am = await (await fetch(`http://127.0.0.1:${port}/api/tournaments/7/ratings/annulled`)).json();
  ok(am.players.withIds === 2 && am.rated.length === 0 && am.cov.length === 2 && am.games === 52 && JSON.stringify(reqs()) === '[3,5]', 'annulled endpoint: 2 histories with game ids, no OGS request: ' + JSON.stringify(am.players));
  ok(await waitFor(`/leaves out 2 games annulled on OGS/.test(document.getElementById('sec-visuals').innerText)`, 15000), 'highlights: the games of players 3 and 5 are left out of the biggest upset: ' + (await ev(`(document.getElementById('sec-visuals').innerText.match(/From the[^\\n]*/) || [''])[0]`)));
  // ---- 4. the server refuses players outside the tournament
  const out = await fetch(`http://127.0.0.1:${port}/api/tournaments/7/ratings/player/99999`);
  ok(out.status === 404 && JSON.stringify(reqs()) === '[3,5]', 'endpoint: a player that is not in the tournament is a 404 and costs no OGS request (' + out.status + ')');
  const again = await (await fetch(`http://127.0.0.1:${port}/api/tournaments/7/ratings/player/3`)).json();
  ok(again.cached === true && again.rows.length === 60 && JSON.stringify(reqs()) === '[3,5]', 'endpoint: a cached history is served without an OGS request');
  // ---- 5. scroll position in the Player view survives redraws
  await ev(`document.querySelector('#standTable tr[data-player="3"]').click(); 1`); await sleep(500);
  const room = await ev(`(() => { const s = document.querySelector('#rkDrill .scroll'); return s ? s.scrollHeight - s.clientHeight : -1; })()`);
  ok(room > 40, 'the list under the plot is scrollable (' + room + ' px)');
  const top0 = await ev(`(() => { const s = document.querySelector('#rkDrill .scroll'); s.scrollTop = 60; return s.scrollTop; })()`);
  for (let k = 1; k <= 3; k++) { await sleep(500); await ev(`OGS.ui.redraw(false); 1`); }
  const top1 = await ev(`(() => { const s = document.querySelector('#rkDrill .scroll'); return s ? s.scrollTop : -1; })()`);
  ok(top0 > 0 && top1 === top0, `Player view list keeps its scroll position across redraws (${top0} -> ${top1})`);
  ok(JSON.stringify(reqs()) === '[3,5]', 'redraws caused no new history requests');
  // ---- 6. the full crawl fills the field card; the player's plot stays
  await ev(`document.querySelector('#sec-rank [data-rkact="start"]').click(); 1`);
  const filled = await waitFor(`document.getElementById('rkBody') && !document.getElementById('rkBody').classList.contains('hidden') && document.querySelectorAll('#rkStatus').length && /all .*104|cached on the server/i.test(document.getElementById('rkStatus').innerText)`, 200000);
  ok(filled, 'full crawl finished (field card filled): ' + (await ev(`document.getElementById('rkStatus').innerText.slice(0, 160)`)));
  await sleep(1500);
  const rc2 = JSON.parse(await ev(`JSON.stringify({ heat: !!document.getElementById('rkHeat') && document.getElementById('rkHeat').width > 100, hist: !!document.querySelector('#rkHist svg'), chips: document.querySelectorAll('#rkDateChips .round-chip').length, summary: (document.getElementById('rkSummary') || {}).innerText || '', tbl: !!document.querySelector('#sec-rank table'), search: !!document.querySelector('#sec-rank input.search-box') })`));
  ok(rc2.heat && rc2.hist && rc2.chips >= 3, 'field-wide history (heat map, histogram, key dates) is in the Rank history card: ' + JSON.stringify({ chips: rc2.chips }));
  ok(/Median change/.test(rc2.summary) && !rc2.tbl && !rc2.search, 'card shows the field summary but still no player table/search: ' + rc2.summary.slice(0, 120));
  ok(await ev(`!document.getElementById('rkPBody').classList.contains('hidden')`), 'player plot still shown after the crawl filled the field set');
  ok(await waitFor(`/leaves out 30 games annulled on OGS/.test(document.getElementById('sec-visuals').innerText)`, 15000), 'after the full crawl all 30 finished games are marked annulled: ' + (await ev(`(document.getElementById('sec-visuals').innerText.match(/From the[^\\n]*/) || [''])[0]`)));
  const tro = await ev(`document.getElementById('sec-trophies').innerText`);
  ok(!/Biggest upset\n/i.test(await ev(`document.getElementById('sec-visuals').innerText`)) && /annulled on OGS do not count/.test(tro) && !/stronger, beat/.test(tro), 'no biggest-upset card or upset trophy rows once every finished game is annulled');
  ok(/Most moves|Longest game/i.test(await ev(`document.getElementById('sec-visuals').innerText`)), 'other highlights still use the annulled games');
  await ev(`document.getElementById('sec-rank').scrollIntoView(); 1`); await sleep(300);
  await shot('#sec-rank', 'rank-card-slim.png');
  await ev(`document.querySelector('#standTable tr[data-player="9"]').click(); 1`);
  await sleep(1500);
  ok(await ev(`!document.getElementById('rkPBody').classList.contains('hidden') && /player9/.test(document.querySelector('#sec-player h2').innerText)`), 'after the crawl, a player not fetched singly is shown from the field set');
  ok(!reqs().includes(9) || reqs().filter(x => x === 9).length === 1, 'player 9 fetched once at most');
  // ---- 7. browser-only mode: no cache server
  await ev(`OGS.configure({ statusEndpoint: null }); 1`);
  await ev(`document.querySelector('#standTable tr[data-player="11"]').click(); 1`); await sleep(800);
  const msg = await ev(`(document.getElementById('rkPStatus') || {}).innerText || ''`);
  ok(/Needs the cache server/.test(msg) && await ev(`!document.getElementById('rkPlot') || document.getElementById('rkPBody').classList.contains('hidden')`), 'without the cache server the Player view shows the "needs the cache server" message: ' + msg.slice(0, 60));
  await shot('#pRank', 'player-rank-needs-server.png');
  ok(jsErrors.length === 0, 'no JavaScript errors' + (jsErrors.length ? ': ' + jsErrors[0] : ''));
} finally { try { ws.close(); } catch (e) {} chrome.kill('SIGKILL'); server.kill('SIGTERM'); }
console.log(`${checks - fails}/${checks} checks passed`);
process.exit(fails ? 1 : 0);
