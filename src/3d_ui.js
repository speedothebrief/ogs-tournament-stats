  /* ---------- player journey ---------- */
  function selectPlayer(pid) {
    S.sel = pid;
    renderPlayer(pid);
    renderStandTable();
    renderVisuals();
    renderTrophies();
    $('sec-player').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function renderPlayer(pid) {
    const M = S.M; if (!M) return;
    const tok = ++S.playerTok, gen = S.gen;
    const p = M.playersById.get(pid) || M.fulls.get(pid);
    const r = S.records && S.records.get(pid);
    const el = $('sec-player');
    if (!p && !r) { el.innerHTML = '<h2>Player journey</h2><div class="muted">That player isn\'t in this tournament.</div>'; return; }
    const all = M.players ? standingsSorted(M) : [];
    const pos = all.findIndex(x => x.id === pid) + 1;
    const name = p ? p.username : ('#' + pid);
    const rk = p ? rankLabel(p.ranking, { provisional: p.provisional || (p.dev != null && p.dev >= 160), pro: p.pro }) : '?';
    const played = r ? r.w + r.l + r.t : 0;
    let s = `<h2>${flag(p && p.country)} ${esc(name)} <span class="muted" style="font-size:1rem">${esc(rk)}</span>
      <a class="small" href="https://online-go.com/player/${Number(pid)}" target="_blank" rel="noopener">OGS profile ↗</a></h2>
      <div class="stats-grid">
        <div class="stat"><div class="stat-label">Position</div><div class="stat-value">${pos ? `${pos} <span class="muted small">of ${fmtInt(all.length)}</span>` : '—'}</div></div>
        <div class="stat"><div class="stat-label">Points</div><div class="stat-value">${p && p.points != null ? p.points : '—'}</div></div>
        <div class="stat"><div class="stat-label">Record</div><div class="stat-value">${r ? `${r.w}–${r.l}${r.t ? `–${r.t}` : ''}` : '—'}</div><div class="stat-sub">${played ? ((r.w + 0.5 * r.t) / played * 100).toFixed(0) + '% wins' : ''}</div></div>
        <div class="stat"><div class="stat-label">Open games</div><div class="stat-value">${r ? r.o : 0}</div></div>
        <div class="stat"><div class="stat-label">Status</div><div class="stat-value" style="font-size:1rem">${p && p.dq ? 'Disqualified' : p && p.resigned ? 'Withdrew' : p && p.eliminated ? 'Eliminated' : 'Active'}</div></div>
      </div>`;
    s += rkPlayerHtml();
    if (r) {
      s += `<h3>Results by round</h3><div class="scroll" style="max-height:340px"><table><thead><tr><th>Round</th><th>W–L</th><th>Games (click a result for the board)</th></tr></thead><tbody>`;
      for (const rd of M.rounds) {
        const gs = r.byRound.get(rd.n); if (!gs) continue;
        const w = gs.filter(x => x.res === 'w').length, l = gs.filter(x => x.res === 'l').length;
        s += `<tr><td>R${rd.n}</td><td>${w}–${l}</td><td>${gs.map(x => x.bye ? '<span class="chip c-o">bye</span>' :
          `<span class="chip c-${x.res}" data-game="${Number(x.gid)}" title="${esc(`${x.res === 'w' ? 'Won' : x.res === 'l' ? 'Lost' : x.res === 't' ? 'Tie' : 'Ongoing'} as ${x.color} vs ${pname(x.opp)}`)}">${x.res === 'o' ? '…' : x.res.toUpperCase()}</span> <span class="small">${x.color === 'black' ? '⚫' : '⚪'} vs ${plink(x.opp, pname(x.opp))}</span>`).join('<br>')}</td></tr>`;
      }
      s += '</tbody></table></div>';
      s += `<h3>Wins over the rounds</h3>${journeyChart(M, pid)}`;
    }
    s += `<h3>Open games and when they might end</h3><div id="pOngoing" class="small muted">${r && r.o ? 'Loading…' : 'No open games.'}</div>`;
    s += `<h3>Game stats</h3><div id="pGames" class="small muted">Loading this player's games…</div>`;
    el.innerHTML = s;
    rkPlayerMount(pid);
    if (r && r.o) loadPlayerOngoing(pid, tok, gen);
    loadPlayerGames(pid, tok, gen);
  }
  function journeyChart(M, pid) {
    const n = M.rounds.length; if (!n) return '';
    const me = S.records.get(pid);
    const field = [...S.records.values()];
    const avg = M.rounds.map((_, i) => field.reduce((s, r) => s + r.cum[i], 0) / (field.length || 1));
    const top = M.rounds.map((_, i) => Math.max(...field.map(r => r.cum[i])));
    const W = 560, H = 180, l = 34, b = 24;
    const ymax = Math.max(1, ...top);
    const X = i => l + (n === 1 ? (W - l - 10) / 2 : i / (n - 1) * (W - l - 10)), Y = v => H - b - v / ymax * (H - b - 10);
    const path = arr => arr.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
    let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:${W}px">`;
    for (let v = 0; v <= ymax; v += Math.max(1, Math.ceil(ymax / 5))) s += `<line x1="${l}" x2="${W - 10}" y1="${Y(v)}" y2="${Y(v)}" stroke="#2d3a4d"/><text x="${l - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`;
    M.rounds.forEach((r, i) => { s += `<text x="${X(i)}" y="${H - 6}" text-anchor="middle">R${r.n}</text>`; });
    s += `<path d="${path(top)}" fill="none" stroke="#d29922" stroke-dasharray="4 3"/><path d="${path(avg)}" fill="none" stroke="#8b9bb4" stroke-dasharray="2 3"/><path d="${path(me.cum)}" fill="none" stroke="#58a6ff" stroke-width="2.5"/>`;
    me.cum.forEach((v, i) => { s += `<circle cx="${X(i)}" cy="${Y(v)}" r="3.5" fill="#58a6ff"><title>After R${M.rounds[i].n}: ${v} wins</title></circle>`; });
    return s + `</svg><div class="legend"><span><i style="background:#58a6ff"></i>${esc(pname(pid))}</span><span><i style="background:#d29922"></i>most wins in the field</span><span><i style="background:#8b9bb4"></i>field average</span></div>`;
  }
  async function loadPlayerOngoing(pid, tok, gen) {
    const M = S.M;
    const ok = () => tok === S.playerTok && gen === S.gen;
    try {
      let f = M.fulls.get(pid);
      if (!f) f = await OGS.getFull(pid, M.tid, { priority: 0, isCancelled: () => !ok() });
      if (!ok()) return;
      const P = M.prediction;
      const pg = P ? new Map(P.games.map(g => [g.id, g])) : new Map();
      const games = f.games;
      if (!games.length) { $('pOngoing').innerHTML = 'No open games found in this tournament. They may have just finished.'; return; }
      let s = `<div class="muted" style="margin-bottom:6px">Vacation bank: <b>${f.vacationLeft != null ? esc(fmtDur(f.vacationLeft * 1000)) : '?'}</b>${f.onVacation ? ' <span class="badge b-vac">on vacation now</span>' : ''}${f.supporter ? ' · site supporter (60-day cap)' : ' · 30-day cap'}</div>
        <div class="scroll"><table><thead><tr><th>Game</th><th>Opponent</th><th>Moves</th><th>To move</th><th>Idle</th><th>Likely end</th><th>Chance it's the round's last game</th></tr></thead><tbody>`;
      for (const g of games) {
        const meBlack = g.black.id === pid, opp = meBlack ? g.white : g.black;
        const pr = pg.get(g.id);
        const cs = pr ? pr.h.cs : OGS.gameClockState(g, M.fulls, M.t, Date.now());
        s += `<tr class="clickable" data-game="${Number(g.id)}"><td>${glink(g.id)}</td><td>${plink(opp.id, opp.username)}</td><td>${g.moves.length}</td><td>${cs.cpId === pid ? '<b>this player</b>' : esc(opp.username)}</td><td>${esc(fmtDur(cs.idle))}</td>
          <td>${pr ? `${esc(fmtDate(pr.p50))} <span class="muted">(${esc(fmtDate(pr.p10))} – ${esc(fmtDate(pr.p90))})</span>` : '<span class="muted">no estimate yet</span>'}</td><td>${pr ? (pr.pLast * 100).toFixed(1) + '%' : '—'}</td></tr>`;
      }
      $('pOngoing').innerHTML = s + '</tbody></table></div>';
    } catch (e) { if (ok() && !e.cancelled) $('pOngoing').innerHTML = `<span class="error">Couldn't load open games: ${esc(e.message)}</span>`; }
  }
  async function loadPlayerGames(pid, tok, gen) {
    const M = S.M;
    const ok = () => tok === S.playerTok && gen === S.gen;
    const r = S.records && S.records.get(pid);
    if (!r) { $('pGames').textContent = 'No games.'; return; }
    const list = [...r.byRound.values()].flat().filter(x => !x.bye && x.res !== 'o');
    const CAP = 60;
    const pick = list.slice(-CAP);
    let done = 0;
    const games = [];
    try {
      await Promise.all(pick.map(x => OGS.getGame(x.gid, { priority: 1, isCancelled: () => !ok() }).then(g => {
        games.push(g); if (!M.games.has(g.id)) M.games.set(g.id, g); done++;
        if (ok() && done % 5 === 0) $('pGames').textContent = `Loading this player's games… ${done}/${pick.length}`;
      }).catch(e => { if (e.cancelled) throw e; })));
    } catch (e) { if (e.cancelled) return; }
    if (!ok()) return;
    const el = $('pGames');
    const fin = games.filter(g => g.ended);
    if (!fin.length) { el.textContent = 'No finished games yet.'; return; }
    const mine = fin.map(g => {
      const meBlack = g.black.id === pid, me = meBlack ? g.black : g.white, opp = meBlack ? g.white : g.black;
      const w = OGS.gameWinner(g);
      const res = w == null ? 'annulled' : w === 'tie' ? 't' : (w === 'black') === meBlack ? 'w' : 'l';
      const blackFirst = g.initialPlayer !== 'white';
      const myT = g.moves.filter((m, i) => ((i % 2 === 0) === blackFirst) === meBlack).map(m => m[2]).filter(t => t > 0);
      return { g, me, opp, res, dur: g.ended - g.started, myMed: myT.length ? OGS.median(myT) : null, rankGap: (() => { const o = OGS.sideRank(M, opp).rank, m = OGS.sideRank(M, me).rank; return o != null && m != null ? Math.floor(o) - Math.floor(m) : null; })() };
    });
    const by = (f, dir) => mine.slice().sort((a, b) => dir * (f(a) - f(b)))[0];
    const longest = by(x => x.dur, -1), shortest = by(x => x.dur, 1), most = by(x => x.g.moves.length, -1);
    const both = mine.filter(x => bothPlayedAStone(x.g));
    const shortestBoth = both.length ? both.slice().sort((a, b) => a.g.moves.length - b.g.moves.length || a.dur - b.dur)[0] : null;
    const resigns = mine.map(x => Object.assign({ who: resignedBy(x.g) }, x)).filter(x => x.who);
    const fewestResign = resigns.length ? resigns.slice().sort((a, b) => a.g.moves.length - b.g.moves.length || a.g.ended - b.g.ended)[0] : null;
    const upsAll = mine.filter(x => x.res === 'w' && x.rankGap != null && x.rankGap >= 1);
    const ups = upsAll.filter(x => OGS.countsForUpsets(M, x.g)).sort((a, b) => b.rankGap - a.rankGap); // 1.5.2: annulled games left out
    const upT = OGS.annulledTally(M, upsAll.map(x => x.g));
    const outcomes = {};
    mine.forEach(x => { const k = /point/.test(x.g.outcome || '') ? 'Counted' : (x.g.outcome || 'Other'); outcomes[k] = (outcomes[k] || 0) + 1; });
    const meds = mine.map(x => x.myMed).filter(v => v != null);
    const card = (t, x, v, extra) => x ? `<div class="hl" data-game="${Number(x.g.id)}"><div class="t">${esc(t)}</div><div class="v">${esc(v)}</div><div class="small muted">${extra || `vs ${esc(x.opp.username)} (${esc(rankLabel(OGS.sideRank(M, x.opp).rank))}) · R${esc(x.g.round)} · ${x.res === 'w' ? 'won' : x.res === 'l' ? 'lost' : x.res === 't' ? 'tie' : 'annulled'}`}</div></div>` : '';
    let s = `<div class="muted" style="margin-bottom:8px">Based on ${mine.length} finished game${mine.length === 1 ? '' : 's'}${list.length > CAP ? ` (the latest ${CAP} of ${list.length})` : ''}. Ranks are each player's current OGS rank.</div><div class="hl-grid">
      ${card('Longest game', longest, fmtDur(longest.dur))}${card('Quickest game', shortest, fmtDur(shortest.dur))}${card('Most moves', most, most.g.moves.length + ' moves')}
      ${shortestBoth ? card('Shortest game where both players played at least one stone', shortestBoth, `${shortestBoth.g.moves.length} moves · ${fmtDur(shortestBoth.dur)}`) : ''}
      ${fewestResign ? card('Fewest moves until a resignation', fewestResign, `${fewestResign.g.moves.length} moves`, `${esc(fewestResign.g[fewestResign.who].username)} resigned · ${esc(fmtDate(fewestResign.g.ended))} · vs ${esc(fewestResign.opp.username)} (${esc(rankLabel(OGS.sideRank(M, fewestResign.opp).rank))}) · R${esc(fewestResign.g.round)}`) : ''}
      ${ups.length ? card('Biggest upset win', ups[0], `beat a player ${ups[0].rankGap} rank${ups[0].rankGap === 1 ? '' : 's'} stronger`) : ''}
      <div class="hl"><div class="t">Typical time per own move</div><div class="v">${esc(meds.length ? fmtDur(OGS.median(meds)) : '—')}</div><div class="small muted">median across these games</div></div>
      <div class="hl"><div class="t">How games ended</div><div class="v" style="font-size:.95rem">${Object.entries(outcomes).map(([k, v]) => `${esc(k)}: ${v}`).join(' · ')}</div></div></div>`;
    if (ups.length > 1) s += `<div class="small" style="margin-top:8px">Wins against stronger players: ${ups.map(x => `<a href="#" data-game="${Number(x.g.id)}">${esc(x.opp.username)} (+${x.rankGap})</a>`).join(', ')}</div>`;
    if (upT.out || upT.unknown) s += `<div class="small muted" style="margin-top:4px">${upT.out ? `${upT.out} win${upT.out === 1 ? '' : 's'} against a stronger player not counted as an upset: annulled on OGS.` : ''}${upT.out && upT.unknown ? ' ' : ''}${upT.unknown ? `${upT.unknown} not yet checked for annulment (counted).` : ''}</div>`;
    el.innerHTML = s;
    renderVisuals();
    renderTrophies();
  }
