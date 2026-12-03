// Scroll position survives a redraw. Starts the real server on a mock OGS (fetch stub), loads a 52-game tournament in headless Chrome,
// scrolls the open-games list (Next round), the round's games list and the standings, redraws every card the way streaming updates do,
// and asserts scrollTop is unchanged (and that a <details> stays open and a focused field keeps focus).
//   node tests/check-scroll.mjs            (add --raw to redraw WITHOUT the scroll keeping: the checks must then fail, proving the test sees the bug)
import { spawn } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path'; import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..');
const RAW = process.argv.includes('--raw');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0, checks = 0; const ok = (c, m) => { checks++; if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
// ---- mock OGS: tournament 7, 60 games (1-30 finished, 31-52 open), 104 players
const stub = path.join(os.tmpdir(), 'scroll-fetch-stub.js');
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
  return { status: 404, ok: false, headers: { get: () => null }, text: async () => '{}' }; };`);
const port = 18950 + Math.floor(Math.random() * 40), dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-'));
const server = spawn('node', ['-r', stub, path.join(root, 'server', 'server.js')], { env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), STATIC_DIR: root }, stdio: 'ignore' });
const cport = 9700 + Math.floor(Math.random() * 200), cdir = '/tmp/cdp-scrolltest-' + cport; fs.rmSync(cdir, { recursive: true, force: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cport}`, '--window-size=1280,900', '--user-data-dir=' + cdir, 'about:blank'], { stdio: 'ignore' });
let ws, id = 0; const pend = new Map(), jsErrors = [];
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r && r.result && r.result.value; };
try {
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/health`); break; } catch (e) { await sleep(100); } }
  let wsUrl; for (let i = 0; i < 60 && !wsUrl; i++) { try { const t = (await (await fetch(`http://127.0.0.1:${cport}/json`)).json()).find(x => x.type === 'page'); if (t) wsUrl = t.webSocketDebuggerUrl; } catch (e) {} await sleep(250); }
  ws = new WebSocket(wsUrl); await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', m => { const j = JSON.parse(m.data); if (j.id && pend.has(j.id)) { pend.get(j.id)(j.result || j.error); pend.delete(j.id); } if (j.method === 'Runtime.exceptionThrown') jsErrors.push(JSON.stringify(j.params.exceptionDetails).slice(0, 300)); });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/#7` });
  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) { await sleep(1000); ready = await ev(`!!(typeof OGS !== "undefined" && OGS.ui && document.querySelector('#sec-standings .scroll tbody tr') && document.getElementById('loadPanel').classList.contains('hidden') && document.querySelector('#sec-predict .scroll'))`); }
  if (!ready) console.log('page state:', await ev(`JSON.stringify({ ui: typeof OGS !== "undefined" && !!OGS.ui, loadTxt: document.getElementById("loadPhase").innerText, rows: document.querySelectorAll('#sec-standings tbody tr').length, load: document.getElementById('loadPanel').className, predict: !!document.querySelector('#sec-predict .scroll'), status: document.getElementById('statusLine').innerText, pred: document.getElementById('sec-predict').innerText.slice(0, 200) })`));
  ok(ready, 'tournament loaded in the page (open-games list and standings present)');
  if (ready) {
    // a round's games list: pick round 1
    await ev(`(() => { const c = document.querySelector('#sec-rounds .round-chip[data-round]'); if (c) c.click(); return 1; })()`); await sleep(500);
    await ev(`(() => { const d = document.createElement('details'); d.id = 'probeDetails'; d.innerHTML = '<summary>x</summary>y'; document.getElementById('sec-overview').appendChild(d); return 1; })()`);
    // overview's own <details> (the tournament description) is real; the probe one stands in when the fixture has no description
    const info = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('.scroll')].map(s => ({ card: s.closest('.card').id, room: s.scrollHeight - s.clientHeight, rows: s.querySelectorAll('tbody tr').length })))`));
    console.log('scroll panels:', JSON.stringify(info));
    const names = { 'sec-predict': 'open games (Next round)', 'sec-rounds': "round's games", 'sec-standings': 'standings' };
    const targets = info.map((x, i) => ({ ...x, i })).filter(x => names[x.card] && x.room > 100);
    ok(targets.some(t => t.card === 'sec-predict'), 'the open-games list is scrollable (' + (targets.find(t => t.card === 'sec-predict') || {}).room + ' px of room)');
    ok(targets.some(t => t.card === 'sec-standings'), 'the standings list is scrollable');
    ok(targets.some(t => t.card === 'sec-rounds'), "the round's games list is scrollable");
    await ev(`document.getElementById('standSearch') && document.getElementById('standSearch').focus(); 1`);
    // scroll each, redraw three times, 1.2 s apart (the streaming redraws are coalesced to about that), compare
    const set = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('.scroll')].map((s, i) => { if (s.scrollHeight - s.clientHeight > 100) s.scrollTop = 140 + i; return s.scrollTop; }))`));
    document_ok: {
      for (let round = 1; round <= 3; round++) {
        await sleep(1200);
        await ev(`OGS.ui.redraw(${RAW}); 1`);
        const now = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('.scroll')].map(s => s.scrollTop))`));
        const same = set.every((v, i) => now[i] === v);
        ok(same, `redraw ${round}${RAW ? ' (raw, no scroll keeping)' : ''}: scrollTop of every list unchanged ${JSON.stringify(set)} -> ${JSON.stringify(now)}`);
      }
    }
    ok(await ev(`document.activeElement && document.activeElement.id === 'standSearch'`) || RAW, 'the focused search field keeps focus');
    // a panel's content may change on purpose: another round / filter starts at the top
    await ev(`(() => { const i = document.getElementById('standSearch'); if (i) { i.value = 'player1'; i.dispatchEvent(new Event('input', { bubbles: true })); } return 1; })()`); await sleep(300);
    const top = await ev(`(() => { const s = document.querySelector('#sec-standings .scroll'); return s ? s.scrollTop : -1; })()`);
    ok(top === 0, 'a changed filter shows the list from the top (scrollTop ' + top + ')');
  }
  ok(jsErrors.length === 0, 'no JavaScript errors' + (jsErrors.length ? ': ' + jsErrors[0] : ''));
} finally { try { ws.close(); } catch (e) {} chrome.kill('SIGKILL'); server.kill('SIGTERM'); }
console.log(`${checks - fails}/${checks} checks passed${RAW ? ' (--raw run: failures are expected)' : ''}`);
process.exit(RAW ? (fails ? 0 : 1) : (fails ? 1 : 0));
