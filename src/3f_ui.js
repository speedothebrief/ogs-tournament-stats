  /* ---------- game modal with board ---------- */
  function boardSVG(g, size = 320) {
    const { W, H, b, last } = OGS.boardPosition(g);
    const pad = 14, cell = (size - 2 * pad) / (Math.max(W, H) - 1);
    const X = i => pad + i * cell;
    let s = `<svg viewBox="0 0 ${size} ${size}" width="100%" style="max-width:${size}px;background:#dcb35c;border-radius:6px" role="img" aria-label="Board position">`;
    for (let i = 0; i < W; i++) s += `<line x1="${X(i)}" y1="${X(0)}" x2="${X(i)}" y2="${X(H - 1)}" stroke="#5a4a2a" stroke-width="0.7"/>`;
    for (let j = 0; j < H; j++) s += `<line x1="${X(0)}" y1="${X(j)}" x2="${X(W - 1)}" y2="${X(j)}" stroke="#5a4a2a" stroke-width="0.7"/>`;
    const stars = W === 19 && H === 19 ? [3, 9, 15] : W === 13 && H === 13 ? [3, 6, 9] : W === 9 && H === 9 ? [2, 4, 6] : [];
    for (const x of stars) for (const y of stars) s += `<circle cx="${X(x)}" cy="${X(y)}" r="${Math.max(1.5, cell * 0.1)}" fill="#5a4a2a"/>`;
    for (let i = 0; i < b.length; i++) if (b[i]) s += `<circle cx="${X(i % W)}" cy="${X((i / W) | 0)}" r="${cell * 0.47}" fill="${b[i] === 1 ? '#111' : '#f4f4f4'}" stroke="#333" stroke-width="0.5"/>`;
    if (last != null && b[last]) s += `<circle cx="${X(last % W)}" cy="${X((last / W) | 0)}" r="${cell * 0.2}" fill="none" stroke="${b[last] === 1 ? '#fff' : '#000'}" stroke-width="1.5"/>`;
    return s + '</svg>';
  }
  async function openGame(gid) {
    const M = S.M; if (!M) return;
    const bg = $('modalBg'), md = $('modal');
    const tok = ++S.modalTok;
    bg.style.display = 'flex';
    md.innerHTML = `<div class="muted">Loading game #${Number(gid)}…</div>`;
    try {
      let g = M.games.get(gid);
      if (!g) { g = await OGS.getGame(gid, { priority: -1 }); M.games.set(g.id, g); }
      if (tok !== S.modalTok) return;
      const w = OGS.gameWinner(g);
      const ho = M.prediction && M.prediction.games.find(x => x.id === gid);
      const cs = ho ? ho.h.cs : (!g.ended && g.clock ? OGS.gameClockState(g, M.fulls, M.t, Date.now()) : null);
      const mt = g.moves.map(m => m[2]).filter(t => t > 0);
      md.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h2 style="margin:0">Game #${Number(g.id)} · Round ${esc(g.round)}</h2><button class="secondary" data-act="close">Close</button></div>
        <div class="modal-grid"><div>${boardSVG(g)}<div class="muted small" style="margin-top:4px">${g.ended ? 'Final position' : 'Current position'} after ${g.moves.length} moves, replayed from the move list.</div></div>
        <div class="kv">
          <div>Black</div><div>${flag(playerCountry(g.black.id))} ${plink(g.black.id, g.black.username)} ${esc(rankLabel(OGS.sideRank(M, g.black).rank))}${w === 'black' ? ' 🏆' : ''}</div>
          <div>White</div><div>${flag(playerCountry(g.white.id))} ${plink(g.white.id, g.white.username)} ${esc(rankLabel(OGS.sideRank(M, g.white).rank))}${w === 'white' ? ' 🏆' : ''}</div>
          <div>Result</div><div>${g.ended ? esc(`${w === 'tie' ? 'Tie' : (w === 'black' ? 'Black' : 'White') + ' won'}${g.outcome ? ' by ' + g.outcome : ''}`) + (g.annulled ? ' <span class="muted small">(not rated: annulled on OGS)</span>' : '') : 'In progress'}</div>
          <div>Started</div><div>${esc(fmtDate(g.started))}</div>
          <div>${g.ended ? 'Ended' : 'Running for'}</div><div>${g.ended ? `${esc(fmtDate(g.ended))} (${esc(fmtDur(g.ended - g.started))})` : esc(fmtDur(Date.now() - g.started))}</div>
          <div>Moves</div><div>${g.moves.length}${mt.length ? ` · median ${esc(fmtDur(OGS.median(mt)))} per move, slowest ${esc(fmtDur(Math.max(...mt)))}` : ''}</div>
          ${cs ? `<div>To move</div><div>${esc(cs.cpColor || '?')} · idle ${esc(fmtDur(cs.idle))} · clock ≈ ${esc(fmtDur(cs.clockLeft))}</div><div>If they stop playing</div><div>times out around ${esc(fmtDate(cs.stall))}</div>` : ''}
          ${ho ? `<div>Likely end</div><div>${esc(fmtDate(ho.p50))} (${esc(fmtDate(ho.p10))} – ${esc(fmtDate(ho.p90))})</div><div>Chance it's the last game of the round</div><div>${(ho.pLast * 100).toFixed(1)}%</div>` : ''}
        </div></div>
        <div style="margin-top:12px"><a href="https://online-go.com/game/${Number(g.id)}" target="_blank" rel="noopener">Open on OGS ↗</a></div>`;
    } catch (e) { if (tok === S.modalTok) md.innerHTML = `<div class="error">Couldn't load the game: ${esc(e.message)}</div><button class="secondary" data-act="close">Close</button>`; }
  }

  /* ---------- method & sources ---------- */
  function renderMethod() {
    $('sec-method').innerHTML = `<h2>About this page</h2><div class="small">
      <p>This page helps you see how a tournament is going and when the next round is likely to start. It uses publicly available data from Online-Go.com and is not affiliated with OGS.</p>
      <p><b>When a round starts.</b> The next round begins when the last game of the current round finishes, usually within seconds.</p>
      <p><b>Vacation.</b> Players who are not site supporters can bank up to 30 days of vacation and earn back 1 day for every 8 days they are not on vacation. Site supporters can bank up to 60 days and earn back 1 day per 5 days. Vacation pauses the clocks in a player's correspondence games. Auto-vacation, which is on by default, turns vacation on shortly before a game would time out if the player still has vacation left. Players can switch that off in Settings. A tournament can also turn vacation off. Sources: <a href="https://forums.online-go.com/t/query-about-my-vacation-time/2024" target="_blank" rel="noopener">OGS forum on vacation</a>, <a href="https://forums.online-go.com/t/auto-vacation/59656" target="_blank" rel="noopener">auto-vacation announcement</a>.</p>
      <p><b>Weekends.</b> Games that pause on weekends stop the clock from Saturday 00:00 to Sunday 24:00 UTC (<a href="https://forums.online-go.com/t/time-zone-settings/26027/10" target="_blank" rel="noopener">forum</a>).</p>
      <p><b>Round dashboard.</b> The panels follow the stats the tournament director posts on the forum. They use the round tables (who played whom, and the result), the players list and, for dates, the finished games loaded so far. A <i>group</i> is a set of players who play each other in a round (OGS does not list groups; they are found from the pairings), and the group panels are hidden when a round is not made of groups. OGS does not say when a player was disqualified or resigned, so the &ldquo;players gone&rdquo; timelines date a player by their first game lost on time or by resignation, which is an approximation.</p>
      <p><b>Ranks next to players in game lists, the game view, upsets and trophies.</b> These show each player's current OGS rank from the tournament's player list (the same rank as in the standings and the Player view), not the rank they had when the game was played. A game that OGS annulled for ratings still counts with its result, as it does in the tournament's round tables, except in the upset stats (wins against stronger players, biggest upset, the Biggest Upset and Giant Slayer trophies), which leave annulled games out. Whether a game was annulled comes from OGS's flag on the game record when the record carries it (api/v1 records), otherwise from the players' rating histories on the cache server: OGS leaves annulled games out of them, so a game missing from a history fetched after it ended is treated as annulled. In older tournaments OGS also leaves some correspondence timeouts out of the rating histories that it never annulled, and those are left out of the upset stats too. A game with no marker yet (neither player's history on the server) still counts.</p>
      <p><b>Rank history.</b> Rank is computed from each player's rating after every rated game with OGS's formula (rank = ln(rating / 525) × 23.15, and back, rating = 525 × e^(rank / 23.15); the same constants as OGS's own code, matching the rank OGS reports for 2,230 tournament players and 54 other accounts to better than 1e-9, once the 25k–9d limit the API applies is taken into account). Histories come from OGS's rating-history files, collected by the cache server (browsers cannot fetch them directly). OGS does not say when each player registered, so the field summary and each player's figures compare everyone at the tournament's scheduled start (you can pick another date). The <b>Rank history</b> card is about the whole field (how the ranks of all players were spread over time); one player's own rank plot and figures (rank at the start, before, latest, games and losses) are in that player's stats — click a name anywhere. That plot needs only that player's history, so it loads on its own even before the field's histories have been collected. Ratings change for many ordinary reasons — breaks, a new account settling, real change in strength, pool-wide shifts — so these are descriptions, not explanations.</p>
      <p><b>Loading.</b> A tournament is only fetched when you ask for it — this page does not re-crawl on a timer. OGS limits how quickly we can request data, so a large tournament can take a few minutes the first time. After the first view is ready, every remaining game is cached in the background (finished games are kept; live data is refreshed on the next visit). If this page is served with its cache service, that crawl continues on the server even if you leave, and the next visitor gets the cached games immediately. Otherwise finished games are kept in this browser (about a 10 GB ceiling, less in some browsers such as Safari). Sometimes the round list on OGS is a little behind; if a game has already ended, this page counts it as finished.</p>
      <p><b>Favorites and recently viewed.</b> The bar on the left (the ☰ Tournaments button on narrow screens or when it is hidden) lists the tournaments you starred (☆ next to a tournament's name, or in the bar) and the last 15 you opened, newest first. Both lists live only in this browser's local storage: nothing is sent to the server, they are not shared between browsers or devices, and clearing site data empties them. Favorites stay until you unstar them; × removes a tournament from the recent list.</p></div>`;
  }

  /* ---------- events ---------- */
  document.addEventListener('error', ev => {
    const t = ev.target;
    if (t && t.tagName === 'IMG' && t.classList.contains('flag') && t.dataset.fb !== '1') {
      t.dataset.fb = '1';
      t.removeAttribute('srcset');
      t.src = FLAG_PLACEHOLDER;
    }
  }, true);
  document.addEventListener('click', e => {
    if (e.target === $('modalBg')) { $('modalBg').style.display = 'none'; return; }
    const gameEl = e.target.closest('[data-game]');
    // Keep ordinary external links, but a game link inside a clickable game row or card opens the board dialog instead
    if (e.target.closest('a[target="_blank"]') && !gameEl) return;
    const a = e.target.closest('[data-act],[data-player],[data-game],[data-round],[data-dround]');
    if (!a) return;
    const act = a.getAttribute('data-act');
    if (act === 'close') { $('modalBg').style.display = 'none'; return; }
    if (act === 'holdall') { S.holdAll = !S.holdAll; renderPrediction(); return; }
    if (act === 'morestand') { S.standLimit += 500; renderStandTable(); return; }
    if (act === 'clearsearch') { e.preventDefault(); clearSearchBox(a.getAttribute('data-for')); return; }
    if (a.hasAttribute('data-player')) { e.preventDefault(); $('modalBg').style.display = 'none'; selectPlayer(Number(a.getAttribute('data-player'))); return; }
    if (a.hasAttribute('data-game')) { e.preventDefault(); openGame(Number(a.getAttribute('data-game'))); return; }
    if (a.hasAttribute('data-dround')) { S.dashRound = Number(a.getAttribute('data-dround')); S.dashMemo = null; renderDash(); return; }
    if (a.hasAttribute('data-round')) { S.roundSel = Number(a.getAttribute('data-round')); S.roundFilter = ''; renderRounds(); $('sec-rounds').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  });
  document.addEventListener('input', e => {
    if (e.target.classList && e.target.classList.contains('search-box')) syncSearchClear(e.target);
    if (e.target.id === 'standSearch') { S.standFilter = e.target.value; S.standLimit = 300; renderStandTable(); }
    if (e.target.id === 'roundSearch') { S.roundFilter = e.target.value; const pos = e.target.selectionStart; renderRoundDetail(); const inp = $('roundSearch'); if (inp) { syncSearchClear(inp); inp.focus(); inp.setSelectionRange(pos, pos); } }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      const t = e.target;
      if (t && t.classList && t.classList.contains('search-box') && t.value) {
        e.preventDefault();
        clearSearchBox(t.id);
        return;
      }
      $('modalBg').style.display = 'none';
    }
  });
  $('loadBtn').addEventListener('click', load);
  $('cancelBtn').addEventListener('click', cancelLoad);
  $('tInput').addEventListener('keydown', e => { if (e.key === 'Enter') load(); });
  /* ---------- keep the reader's place across redraws ----------
     The cards are redrawn from scratch while games stream in (coalesced every 1.5 s or so), when the server pushes progress, and when ratings arrive.
     Replacing a card's HTML throws away the scroll position of the lists inside it (the open-games list, the round's games, the standings, the rank
     table), which sent the reader back to the top. Each render function below is wrapped: it records the scroll offsets of the .scroll panels
     inside its card, the open/closed state of <details> and the focused field, runs, and puts them back. A panel is matched by its position and its
     first header cell; when what the card shows has changed on purpose (another player, round, filter) the key differs and it starts at the top. */
  function keepView(fn, rootId, keyFn) {
    let lastKey = null;
    return function () {
      const root = document.getElementById(rootId);
      const key = keyFn ? String(keyFn.apply(null, arguments)) : '';
      if (!root || key !== lastKey) { lastKey = key; return fn.apply(this, arguments); }
      const panels = [...(root.classList.contains('scroll') ? [root] : []), ...root.querySelectorAll('.scroll')];
      const fp = e => { const th = e.querySelector('th'); return (th ? th.textContent : '') + '|' + e.scrollHeight; };
      const saved = panels.filter(e => e.scrollTop || e.scrollLeft).map(e => ({ i: panels.indexOf(e), top: e.scrollTop, left: e.scrollLeft, head: (e.querySelector('th') || {}).textContent || '' }));
      const open = [...root.querySelectorAll('details')].map(d => d.open);
      const a = document.activeElement;
      const foc = a && a !== document.body && root.contains(a) && a.id ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
      const r = fn.apply(this, arguments);
      const now = [...(root.classList.contains('scroll') ? [root] : []), ...root.querySelectorAll('.scroll')];
      for (const v of saved) { const e = now[v.i]; if (e && ((e.querySelector('th') || {}).textContent || '') === v.head) { e.scrollTop = v.top; e.scrollLeft = v.left; } }
      root.querySelectorAll('details').forEach((d, i) => { if (open[i] != null) d.open = open[i]; });
      if (foc) { const f = document.getElementById(foc.id); if (f && document.activeElement !== f) { try { f.focus({ preventScroll: true }); if (foc.s != null && f.setSelectionRange) f.setSelectionRange(foc.s, foc.e); } catch (e) {} } }
      return r;
    };
  }
  const rawRender = { renderPrediction, renderRounds, renderRoundDetail, renderStandings, renderStandTable, renderVisuals, renderTrophies, renderDash, renderOverview };
  renderPrediction = keepView(renderPrediction, 'sec-predict');
  renderRounds = keepView(renderRounds, 'sec-rounds');
  renderRoundDetail = keepView(renderRoundDetail, 'roundDetail', () => S.roundSel);
  renderStandings = keepView(renderStandings, 'sec-standings');
  renderStandTable = keepView(renderStandTable, 'standTable', () => S.standFilter);
  renderPlayer = keepView(renderPlayer, 'sec-player', pid => pid);
  renderVisuals = keepView(renderVisuals, 'sec-visuals');
  renderTrophies = keepView(renderTrophies, 'sec-trophies');
  renderDash = keepView(renderDash, 'sec-dash', () => S.dashRound);
  renderOverview = keepView(renderOverview, 'sec-overview');
  rkRenderDrill = keepView(rkRenderDrill, 'rkDrill', () => S.rk ? S.rk.player + '/' + S.rk.refT : '');
  /* Hook for tests/check-scroll.mjs: redraw every card the way the streaming updates do (raw = without the scroll keeping, to prove the test sees the bug) */
  OGS.ui = { redraw(raw) { const R = raw ? rawRender : { renderPrediction, renderRounds, renderRoundDetail, renderStandings, renderStandTable, renderVisuals, renderTrophies, renderDash, renderOverview };
    if (S.M && S.M.prediction) R.renderPrediction(); R.renderRounds(); (raw ? R.renderStandTable : R.renderStandings)(); R.renderDash(); R.renderVisuals(); R.renderTrophies(); R.renderOverview(); if (S.sel) renderPlayer(S.sel); } };

  window.addEventListener('hashchange', () => { const id = parseId(location.hash.slice(1)); if (id && (!S.M || S.M.tid !== id)) { $('tInput').value = String(id); load(); } });
  try { OGS.configureFromPage(); } catch (e) {}
  renderMethod();
  const fromHash = parseId(location.hash.slice(1));
  if (fromHash) { $('tInput').value = String(fromHash); load(); }
})();
