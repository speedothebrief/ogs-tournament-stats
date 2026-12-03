  /* ---------- prediction ---------- */
  function renderPrediction() {
    const M = S.M; if (!M) return;
    const t = M.t, el = $('sec-predict');
    const nR = t.type === 'roundrobin' ? 1 : OGS.num(t.settings.num_rounds);
    const finalRound = nR != null && M.currentRound >= nR;
    let h = `<h2>${finalRound ? 'Final round: when does the tournament end?' : 'When does the next round start?'}</h2>`;
    if (!t.started) {
      el.innerHTML = h + `<div class="headline">This tournament hasn't started yet${t.timeStart ? ` (scheduled start: <b>${esc(fmtDate(t.timeStart, 'time'))}</b>)` : ''}.</div>`; return;
    }
    if (t.ended) {
      el.innerHTML = '<h2>Tournament finished</h2>' + `<div class="headline">Finished on <b>${esc(fmtDate(t.ended))}</b> after ${esc(fmtDur(t.ended - t.started))}.</div>` + historyTable(M) + roundLengthNote(M);
      return;
    }
    const P = M.prediction;
    if (!P) {
      el.innerHTML = h + `<div class="headline">All games in this round have finished. The next round usually starts within seconds. Try reloading in a minute.</div>` + staleNote(M) + historyTable(M);
      return;
    }
    const cur = M.roundInfo.find(r => r.n === M.currentRound);
    const span = P.p95 - P.p05, pr = prec(span);
    const what = finalRound ? 'The tournament most likely ends' : `Round ${M.currentRound + 1} most likely starts`;
    h += `<div class="headline">${esc(what)} around <b style="color:var(--accent)">${esc(fmtDate(P.p50, pr))}</b>
      <span class="muted">(${esc(fmtDur(P.p50 - M.now))} from now)</span>. Early to late: ${esc(fmtDate(P.p05, pr))} to ${esc(fmtDate(P.p95, pr))}.</div>
      <div class="hero">
        <div class="box"><div class="stat-label">Early</div><div class="big">${esc(fmtDate(P.p05, pr))}</div><div class="stat-sub">${esc(fmtDur(P.p05 - M.now))} from now</div></div>
        <div class="box likely"><div class="stat-label">Likely</div><div class="big">${esc(fmtDate(P.p50, pr))}</div><div class="stat-sub">${esc(fmtDur(P.p50 - M.now))} from now</div></div>
        <div class="box"><div class="stat-label">Late</div><div class="big">${esc(fmtDate(P.p95, pr))}</div><div class="stat-sub">${esc(fmtDur(P.p95 - M.now))} from now</div></div>
        <div class="box"><div class="stat-label">Round ${esc(M.currentRound)} so far</div><div class="big">${esc(fmtDur(M.now - (cur && cur.start)))}</div><div class="stat-sub">${fmtInt(M.holdouts.length)} game${M.holdouts.length === 1 ? '' : 's'} still open</div></div>
      </div>
      ${histogramSVG(P, M.now)}
      ${howWeEstimate()}
      ${holdoutTable(M, P)}
      ${vacationBlock(M)}
      ${staleNote(M)}
      <h3>Compared with this tournament's history</h3>
      ${historyTable(M, P)}
      ${tournamentEndBlock(M)}`;
    el.innerHTML = h;
  }
  function howWeEstimate() {
    return `<details class="how-est" style="margin-top:14px"><summary>How we estimate</summary>
      <div class="small" style="margin-top:8px">We compare each unfinished game to similar finished games in this tournament to estimate when it will end. A round starts once its last game finishes. Dates are shown as early, likely, and late.</div>
      <div class="small" style="margin-top:8px"><b>Games in the scoring phase</b> (both players passed, now marking dead stones) are not treated like games still being played: their clocks are paused, and OGS gives the players 24 hours to agree on the marks, after which the game is scored as it stands. We estimate each one from how long finished games of this tournament that ended by score spent in that phase (those still scoring after the same time), and never later than the scoring timer OGS reports for that game. If no finished game is comparable, we show that timer as the latest end. Assumptions: a player changing the marks restarts the timer, which we do not model; games already waiting longer than any finished game fall back to the timer.</div>
      <div class="small" style="margin-top:8px"><b>Paused games.</b> A game paused by vacation uses the time left on the clock when it was paused, not time that passed while it was paused. A game whose clock already ran out and is not paused is counted as ending now.</div></details>`;
  }
    function histogramSVG(P, now) {
    const W = 760, H = 150, pad = 30;
    const arr = P.roundEnds; const lo = arr[0], hi = arr[arr.length - 1];
    const x0 = Math.min(lo, now), x1 = Math.max(hi, x0 + DAY);
    const bins = 48, bw = (x1 - x0) / bins, cnt = new Array(bins).fill(0);
    for (const v of arr) cnt[Math.min(bins - 1, Math.floor((v - x0) / bw))]++;
    const mx = Math.max(...cnt);
    const X = v => pad + (v - x0) / (x1 - x0) * (W - 2 * pad);
    let s = `<svg viewBox="0 0 ${W} ${H + 34}" width="100%" role="img" aria-label="Estimated dates when the last open game ends">`;
    cnt.forEach((c, i) => { const bh = mx ? c / mx * H * 0.8 : 0; s += `<rect x="${X(x0 + i * bw) + 0.5}" y="${H - bh}" width="${Math.max(1, (W - 2 * pad) / bins - 1)}" height="${bh}" fill="#58a6ff" opacity="0.55"><title>${esc(fmtDate(x0 + i * bw))}</title></rect>`; });
    const line = (v, col, lab, dy) => `<line x1="${X(v)}" x2="${X(v)}" y1="8" y2="${H}" stroke="${col}" stroke-dasharray="4 3"/><text x="${X(v) + 3}" y="${14 + dy}" style="fill:${col}">${esc(lab)}</text>`;
    s += line(now, '#8b9bb4', 'today', 0) + line(P.p05, '#d29922', 'early', 12) + line(P.p50, '#3fb950', 'likely', 24) + line(P.p95, '#d29922', 'late', 12);
    s += `<line x1="${pad}" x2="${W - pad}" y1="${H}" y2="${H}" stroke="#2d3a4d"/>`;
    for (let i = 0; i <= 5; i++) { const v = x0 + (x1 - x0) * i / 5; s += `<text x="${X(v)}" y="${H + 16}" text-anchor="middle">${esc(fmtDate(v, (x1 - x0) > 120 * DAY ? 'month' : 'day'))}</text>`; }
    s += `<text x="${W / 2}" y="${H + 31}" text-anchor="middle">Estimated date the last open game ends</text></svg>`;
    return s;
  }
  function holdoutTable(M, P) {
    const rows = S.holdAll ? P.games : P.games.slice(0, 20);
    const badge = (h) => {
      const b = [];
      for (const pid of h.cs.vacKeys) b.push(`<span class="badge b-vac">${esc(pname(pid))} on vacation</span>`);
      if (h.cs.weekendPaused) b.push('<span class="badge b-wk">weekend pause</span>');
      if (h.cs.playerPaused) b.push('<span class="badge b-res">paused</span>');
      if (h.cs.stoneRemoval) b.push('<span class="badge b-ok" title="Marking dead stones: clocks are paused; OGS ends the game when its 24 h scoring timer runs out">scoring</span>');
      if (h.cs.expired) b.push('<span class="badge b-res" title="The clock has run out; OGS will end the game by timeout">clock expired</span>');
      return b.join(' ');
    };
    const vacOf = id => { const f = M.fulls.get(id); return f && f.vacationLeft != null ? fmtDur(f.vacationLeft * 1000) : '?'; };
    let s = `<h3>Games holding up the round</h3><div class="muted small" style="margin-bottom:6px">Sorted by how often each game is estimated to be the last one to finish. “If they stop playing” is when the game would time out if the player to move never moved again. Click a row to see the board.</div>
      <div class="scroll"><table><thead><tr><th>Game</th><th>Black</th><th>White</th><th>Moves</th><th>To move · idle</th><th>Clock left</th><th>Vacation left (Black / White)</th><th>If they stop playing</th><th>Likely end</th><th>Chance it's last</th></tr></thead><tbody>`;
    for (const g of rows) {
      const h = g.h, gm = h.game, cs = h.cs;
      const mover = cs.cpColor ? esc(gm[cs.cpColor].username) : '?';
      const gp = prec(g.p90 - g.p10);
      s += `<tr class="clickable" data-game="${Number(gm.id)}"><td>${glink(gm.id)}</td>
        <td>${plink(gm.black.id, gm.black.username)}<br><span class="muted small">${esc(rankLabel(OGS.sideRank(M, gm.black).rank))}</span></td>
        <td>${plink(gm.white.id, gm.white.username)}<br><span class="muted small">${esc(rankLabel(OGS.sideRank(M, gm.white).rank))}</span></td>
        <td>${gm.moves.length}</td><td>${mover}<br><span class="muted small">idle ${esc(fmtDur(cs.idle))}</span> ${badge(h)}</td>
        <td>${cs.noClock ? 'no limit' : esc(fmtDur(cs.clockLeft))}</td>
        <td>${cs.vacAllowed ? esc(vacOf(gm.black.id) + ' / ' + vacOf(gm.white.id)) : '<span class="muted">disabled</span>'}</td>
        <td>${esc(fmtDate(cs.stall))}${cs.stoneRemoval ? ` <span class="muted small">(scoring timer${cs.srKnown ? '' : ', assumed 24 h'})</span>` : ''}${cs.stallParts && !cs.stallParts.knownVac ? ' <span class="muted small">(vacation unknown)</span>' : ''}</td>
        <td>${esc(fmtDate(g.p50, gp))}<br><span class="muted small">${esc(fmtDate(g.p10, gp))} – ${esc(fmtDate(g.p90, gp))}</span>${g.overrun ? '<br><span class="badge b-res" title="Already longer than the finished games we compared it with">long game</span>' : ''}</td>
        <td><b>${(g.pLast * 100).toFixed(g.pLast < 0.1 ? 1 : 0)}%</b></td></tr>`;
    }
    s += `</tbody></table></div>`;
    if (P.games.length > 20) s += `<div style="margin-top:8px"><button class="secondary" data-act="holdall">${S.holdAll ? 'Show top 20' : `Show all ${P.games.length} open games`}</button></div>`;
    return s;
  }
  function vacationBlock(M) {
    const ids = new Set(M.holdouts.flatMap(h => [h.game.black.id, h.game.white.id]));
    const ps = [...ids].map(id => M.fulls.get(id)).filter(Boolean);
    const on = ps.filter(p => p.onVacation);
    const banks = ps.filter(p => p.vacationLeft != null).sort((a, b) => b.vacationLeft - a.vacationLeft);
    let s = `<h3>Who's on vacation</h3><div class="small">`;
    s += on.length ? `<div><b>${on.length}</b> player${on.length === 1 ? ' is' : 's are'} on vacation right now: ${on.map(p => `${plink(p.id, p.username)} <span class="badge b-vac">${esc(fmtDur(p.vacationLeft * 1000))} left</span>`).join(' ')}</div>`
      : `<div>No player in an open game is on vacation right now.</div>`;
    if (banks.length) s += `<div class="muted" style="margin-top:6px">Vacation banks of the ${banks.length} players with open games: median ${esc(fmtDur(OGS.median(banks.map(p => p.vacationLeft * 1000))))}, largest ${esc(fmtDur(banks[0].vacationLeft * 1000))} (${esc(banks[0].username)}). ${banks.filter(p => p.supporter).length} are site supporters, with a 60-day cap instead of 30.</div>`;
    if (M.t.disableVacation) s += `<div class="note">This tournament has vacation disabled, so vacation doesn't pause its games.</div>`;
    return s + '</div>';
  }
  function staleNote(M) {
    if (!M.staleResults.length) return '';
    return `<div class="note">${M.staleResults.length} game${M.staleResults.length === 1 ? '' : 's'} still shown as unfinished in OGS's round table actually ended: ${M.staleResults.slice(0, 5).map(s => `${glink(s.gid)} on ${esc(fmtDate(s.game.ended))}`).join(', ')}. OGS sometimes doesn't update the round table, so these games are treated as finished.</div>`;
  }
  function historyTable(M, P) {
    const ri = M.roundInfo;
    if (!ri.length) return '';
    const past = ri.filter(r => r.duration != null).map(r => r.duration);
    let s = `<div class="scroll" style="max-height:300px"><table><thead><tr><th>Round</th><th>Started</th><th>Ended</th><th>Length</th><th>Games</th><th>Finished</th></tr></thead><tbody>`;
    for (const r of ri) {
      const isCurR = r.n === M.currentRound && P;
      s += `<tr class="clickable" data-round="${r.n}"><td>R${r.n}</td><td>${esc(fmtDate(r.start))}</td><td>${r.end ? esc(fmtDate(r.end)) : isCurR ? `<span class="muted">estimated ~${esc(fmtDate(P.p50, 'month'))}</span>` : '—'}</td>
        <td>${r.duration != null ? esc(fmtDur(r.duration)) : isCurR ? `<span class="muted">${esc(fmtDur(M.now - r.start))} so far → ~${esc(fmtDur(P.p50 - r.start))}</span>` : '—'}</td><td>${fmtInt(r.matches)}</td><td>${fmtInt(r.finished)}</td></tr>`;
    }
    s += '</tbody></table></div>';
    if (P && past.length) {
      const cur = ri.find(r => r.n === M.currentRound);
      const simLen = P.p50 - cur.start, mx = Math.max(...past), mn = Math.min(...past);
      const cmp = simLen > mx * 1.25 ? `longer than any earlier round (the longest took ${fmtDur(mx)}). Check the games holding up the round: one very slow or long game can explain it.` :
        simLen < mn * 0.75 ? `shorter than every earlier round (the shortest took ${fmtDur(mn)}). Later rounds usually have fewer games, which can make them shorter.` :
        `in line with earlier rounds, which took ${fmtDur(mn)} to ${fmtDur(mx)}.`;
      s += `<div class="note">At this estimate, round ${esc(M.currentRound)} would last about <b>${esc(fmtDur(simLen))}</b> in total, ${esc(cmp)}</div>`;
    } else if (P) s += `<div class="note">This is the first round, so there are no earlier rounds to compare with.</div>`;
    return s;
  }
  function roundLengthNote(M) {
    const past = M.roundInfo.filter(r => r.duration != null).map(r => r.duration);
    if (!past.length) return '';
    return `<div class="note">Rounds took ${esc(fmtDur(Math.min(...past)))} to ${esc(fmtDur(Math.max(...past)))}, with a median of ${esc(fmtDur(OGS.median(past)))}. That's a useful guide to how long rounds of a future edition might take.</div>`;
  }
  function tournamentEndBlock(M) {
    const T = M.tournamentEnd; if (!T || T.remainingRounds === 0) return '';
    return `<h3>Whole tournament</h3><div class="small">With ${T.remainingRounds} more round${T.remainingRounds === 1 ? '' : 's'} after this one, the tournament would end around <b>${esc(fmtDate(T.p50, 'month'))}</b> (early ${esc(fmtDate(T.p05, 'month'))} to late ${esc(fmtDate(T.p95, 'month'))}).</div>`;
  }
