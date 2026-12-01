  /* ---------- rounds ---------- */
  function renderRounds() {
    const M = S.M; if (!M || !M.roundInfo.length) return;
    $('sec-rounds').innerHTML = `<h2>Rounds</h2>${timelineSVG(M)}<div class="round-chips" style="margin:10px 0">${M.roundInfo.map(r => `<span class="round-chip${S.roundSel === r.n ? ' active' : ''}" data-round="${r.n}">Round ${r.n}</span>`).join('')}</div><div id="roundDetail">${S.roundSel == null ? '<div class="muted small">Click a round bar or chip to see its games.</div>' : ''}</div>`;
    if (S.roundSel != null) renderRoundDetail();
  }
  function timelineSVG(M) {
    const ri = M.roundInfo.filter(r => r.start);
    if (!ri.length) return '';
    const P = M.prediction;
    const t0 = ri[0].start;
    const endOf = r => r.end || (r.n === M.currentRound && P ? P.p50 : M.now);
    const t1 = M.t.ended ? Math.max(...ri.map(endOf)) : Math.max(...ri.map(r => (r.n === M.currentRound && P ? P.p90 : endOf(r))), M.now);
    const W = 760, rowH = 26, top = 10, left = 46, H = top + ri.length * rowH + 30;
    const X = v => left + (v - t0) / (t1 - t0 || 1) * (W - left - 170);
    let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Round timeline">`;
    ri.forEach((r, i) => {
      const y = top + i * rowH;
      const e = endOf(r), done = !!r.end;
      s += `<g class="clk" data-round="${r.n}"><rect x="0" y="${y}" width="${W}" height="${rowH - 2}" fill="transparent"/><text x="4" y="${y + 15}">R${r.n}</text>`;
      if (!done && r.n === M.currentRound && P) {
        s += `<rect x="${X(r.start)}" y="${y + 3}" width="${Math.max(2, X(M.now) - X(r.start))}" height="16" rx="3" fill="#58a6ff"/>`;
        s += `<rect x="${X(M.now)}" y="${y + 3}" width="${Math.max(2, X(P.p90) - X(M.now))}" height="16" rx="3" fill="#58a6ff" opacity="0.25"/>`;
        s += `<line x1="${X(P.p50)}" x2="${X(P.p50)}" y1="${y + 1}" y2="${y + 21}" stroke="#3fb950" stroke-width="2"/>`;
        s += `<text x="${X(P.p90) + 6}" y="${y + 15}">${esc(fmtDur(M.now - r.start))} so far · ${fmtInt(r.matches - r.finished)} open</text>`;
      } else {
        s += `<rect x="${X(r.start)}" y="${y + 3}" width="${Math.max(2, X(e) - X(r.start))}" height="16" rx="3" fill="${done ? '#3fb950' : '#58a6ff'}" opacity="0.8"/>`;
        s += `<text x="${X(e) + 6}" y="${y + 15}">${esc(r.duration != null ? fmtDur(r.duration) : fmtDur(M.now - r.start) + ' so far')} · ${fmtInt(r.matches)} games</text>`;
      }
      s += `<title>Round ${r.n}: ${esc(fmtDate(r.start))} → ${esc(r.end ? fmtDate(r.end) : 'ongoing')}</title></g>`;
    });
    const yb = top + ri.length * rowH + 4;
    if (!M.t.ended) s += `<line x1="${X(M.now)}" x2="${X(M.now)}" y1="${top}" y2="${yb}" stroke="#8b9bb4" stroke-dasharray="3 3"/><text x="${X(M.now)}" y="${top + 8}" text-anchor="end" dx="-4">today</text>`;
    for (let i = 0; i <= 4; i++) { const v = t0 + (t1 - t0) * i / 4; s += `<text x="${X(v)}" y="${yb + 16}" text-anchor="middle">${esc(fmtDate(v, 'month'))}</text>`; }
    s += `</svg><div class="legend"><span><i style="background:#3fb950"></i>finished round</span><span><i style="background:#58a6ff"></i>current round</span><span><i style="background:#58a6ff;opacity:.3"></i>estimated range</span><span><i style="background:#3fb950;height:10px;width:2px"></i>likely end</span></div>`;
    return s;
  }
  function renderRoundDetail() {
    const M = S.M, el = $('roundDetail'); if (!M || !el) return;
    const r = M.rounds.find(x => x.n === S.roundSel); const ri = M.roundInfo.find(x => x.n === S.roundSel);
    if (!r) { el.innerHTML = ''; return; }
    const stale = new Set(M.staleResults.map(s => s.gid));
    let bw = 0, ww = 0, tt = 0, open = 0;
    r.m.forEach(m => { const p = parseResult(m[2]); if (p === 'B') bw++; else if (p === 'W') ww++; else if (p === 'T') tt++; else open++; });
    const f = S.roundFilter.trim().toLowerCase();
    const rows = r.m.filter(m => !f || String(pname(m[0])).toLowerCase().includes(f) || String(pname(m[1])).toLowerCase().includes(f));
    const shown = rows.slice(0, 300);
    let s = `<div class="stats-grid" style="margin-bottom:12px">
      <div class="stat"><div class="stat-label">Started</div><div class="stat-value" style="font-size:1rem">${esc(fmtDate(ri && ri.start))}</div></div>
      <div class="stat"><div class="stat-label">Length</div><div class="stat-value" style="font-size:1rem">${esc(ri && ri.duration != null ? fmtDur(ri.duration) : (ri && ri.start ? fmtDur(M.now - ri.start) + ' so far' : '—'))}</div></div>
      <div class="stat"><div class="stat-label">Games</div><div class="stat-value" style="font-size:1rem">${fmtInt(r.m.length)}${r.byes.length ? ` + ${r.byes.length} bye${r.byes.length === 1 ? '' : 's'}` : ''}</div></div>
      <div class="stat"><div class="stat-label">Black / White wins</div><div class="stat-value" style="font-size:1rem">${fmtInt(bw)} / ${fmtInt(ww)}${tt ? ` · ${tt} ties` : ''}</div><div class="stat-sub">${bw + ww ? ((bw / (bw + ww)) * 100).toFixed(1) + '% won by Black' : ''}</div></div>
      <div class="stat"><div class="stat-label">Still open</div><div class="stat-value" style="font-size:1rem">${fmtInt(open)}</div></div></div>
      ${searchField("roundSearch", "Filter round " + r.n + " games by player name…", S.roundFilter)}
      <div class="scroll"><table><thead><tr><th>Game</th><th>Black</th><th>White</th><th>Result</th></tr></thead><tbody>`;
    for (const [b, w, res, gid] of shown) {
      const p = parseResult(res);
      const rtxt = p === 'B' ? '<span class="chip c-w">Black won</span>' : p === 'W' ? '<span class="chip c-w">White won</span>' : p === 'T' ? '<span class="chip c-t">tie</span>' : stale.has(gid) ? '<span class="chip c-o">finished (list not updated yet)</span>' : '<span class="chip c-o">ongoing</span>';
      s += `<tr class="clickable" data-game="${Number(gid)}"><td>${glink(gid)}</td><td${p === 'B' ? ' style="font-weight:600"' : ''}>${plink(b, pname(b))}</td><td${p === 'W' ? ' style="font-weight:600"' : ''}>${plink(w, pname(w))}</td><td>${rtxt}</td></tr>`;
    }
    s += `</tbody></table></div><div class="muted small" style="margin-top:6px">Showing ${fmtInt(shown.length)} of ${fmtInt(rows.length)}${rows.length > shown.length ? '. Type a name to narrow it down' : ''}. Click a row to see the board.</div>`;
    el.innerHTML = s;
  }

  /* ---------- standings ---------- */
  function renderStandings() {
    const M = S.M; if (!M) return;
    const el = $('sec-standings');
    if (!M.players) { el.innerHTML = `<h2>Standings</h2><div class="${M.errors.length ? 'error' : 'muted'}">${M.errors.length ? 'Players could not be loaded.' : 'Loading players…'}</div>`; return; }
    if (!el.querySelector('#standSearch')) {
      el.innerHTML = `<h2>Standings</h2><div class="muted small" style="margin-bottom:8px">Sorted the way OGS sorts them, with points first. W–L comes from the round results. Search matches player names only. Click a player to open their journey.</div>
        ${searchField("standSearch", "Search player name…", S.standFilter)}<div id="standTable"></div>`;
    }
    renderStandTable();
  }
  function renderStandTable() {
    const M = S.M, el = $('standTable'); if (!M || !el || !M.players) return;
    const all = standingsSorted(M);
    const pos = new Map(all.map((p, i) => [p.id, i + 1]));
    const f = S.standFilter.trim().toLowerCase();
    const rows = f ? all.filter(p => String(p.username || '').toLowerCase().includes(f)) : all;
    const shown = rows.slice(0, S.standLimit);
    let s = `<div class="scroll"><table><thead><tr><th>#</th><th>Player</th><th>Rank</th><th>Points</th><th>W–L</th><th>Open</th><th>Status</th></tr></thead><tbody>`;
    for (const p of shown) {
      const r = S.records && S.records.get(p.id);
      const st = p.dq ? '<span class="badge b-dq">Disqualified</span>' : p.resigned ? '<span class="badge b-res">Withdrew</span>' : p.eliminated ? '<span class="badge b-res">Eliminated</span>' : (r && r.o ? '<span class="badge b-ok">Playing</span>' : '');
      s += `<tr class="clickable${S.sel === p.id ? ' sel' : ''}" data-player="${Number(p.id)}"><td>${pos.get(p.id)}</td><td>${flag(p.country)} ${esc(p.username)}</td><td>${esc(rankLabel(p.ranking, { provisional: p.dev != null && p.dev >= 160, pro: p.pro }))}</td>
        <td>${p.points ?? '—'}</td><td>${r ? `${r.w}–${r.l}${r.t ? `–${r.t}` : ''}` : '—'}</td><td>${r && r.o ? r.o : ''}</td><td>${st}</td></tr>`;
    }
    s += `</tbody></table></div><div class="muted small" style="margin-top:6px">${fmtInt(rows.length)} player${rows.length === 1 ? '' : 's'}${rows.length > shown.length ? `, showing the first ${fmtInt(shown.length)} <button class="secondary" data-act="morestand" style="padding:3px 10px;font-size:.8rem;margin-left:6px">Show more</button>` : ''}</div>`;
    el.innerHTML = s;
  }
