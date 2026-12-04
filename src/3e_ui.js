  /* ---------- visuals & highlights ---------- */
  function renderVisuals() {
    const M = S.M; if (!M) return;
    let s = '<h2>Highlights &amp; visuals</h2>';
    if (M.players && S.records) {
      s += `<h3>Race at the top: wins after each round</h3>${progressionChart(M)}`;
      s += `<div class="row2"><div><h3>Players by rank</h3>${rankHist(M)}</div><div><h3>Countries</h3>${countryBars(M)}</div></div>`;
    }
    s += `<h3>Game highlights</h3>${highlights(M)}`;
    $('sec-visuals').innerHTML = s;
  }
  function progressionChart(M) {
    const n = M.rounds.length; if (!n) return '';
    const top = standingsSorted(M).slice(0, 8).map(p => p.id);
    if (S.sel && !top.includes(S.sel)) top.push(S.sel);
    const cols = ['#58a6ff', '#3fb950', '#d29922', '#f85149', '#bc8cff', '#39c5cf', '#ff7b72', '#e3b341'];
    const W = 760, H = 230, l = 34, b = 24, rgt = 150;
    const recs = top.map(id => S.records.get(id)).filter(Boolean);
    if (!recs.length) return '';
    const ymax = Math.max(1, ...recs.map(r => r.cum[n - 1]));
    const X = i => l + (n === 1 ? (W - l - rgt) / 2 : i / (n - 1) * (W - l - rgt)), Y = v => H - b - v / ymax * (H - b - 10);
    let s = `<svg viewBox="0 0 ${W} ${H}" width="100%">`;
    for (let v = 0; v <= ymax; v += Math.max(1, Math.ceil(ymax / 5))) s += `<line x1="${l}" x2="${W - rgt}" y1="${Y(v)}" y2="${Y(v)}" stroke="#2d3a4d"/><text x="${l - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`;
    M.rounds.forEach((r, i) => { s += `<text x="${X(i)}" y="${H - 6}" text-anchor="middle">R${r.n}</text>`; });
    const labels = [];
    recs.forEach((r, k) => {
      const sel = r.id === S.sel, col = sel ? '#ffffff' : cols[k % cols.length];
      const d = r.cum.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${(Y(v) + (k - recs.length / 2) * 0.8).toFixed(1)}`).join('');
      s += `<g class="clk" data-player="${Number(r.id)}"><path d="${d}" fill="none" stroke="${col}" stroke-width="${sel ? 3.5 : 2}" opacity="${sel ? 1 : 0.85}"/><path d="${d}" fill="none" stroke="transparent" stroke-width="10"/><title>${esc(pname(r.id))}</title></g>`;
      labels.push({ y: Y(r.cum[n - 1]), id: r.id, col, sel });
    });
    labels.sort((a, b2) => a.y - b2.y); let lastY = -99;
    for (const lb of labels) { const y = Math.max(lb.y + 4, lastY + 13); lastY = y; s += `<text class="clk" data-player="${Number(lb.id)}" x="${W - rgt + 8}" y="${y}" style="fill:${lb.col};font-weight:${lb.sel ? 700 : 400}">${esc(String(pname(lb.id)).slice(0, 20))}</text>`; }
    return s + `</svg><div class="muted small">The current top 8${S.sel ? ', plus the selected player in white' : ''}. Cumulative wins come from the round results, with ties counted as ½. Official points can also include McMahon starting scores. Click a line or name to open that player.</div>`;
  }
  function rankHist(M) {
    const buckets = new Map();
    for (const p of M.players) { if (p.ranking == null) continue; const k = Math.floor(p.ranking); buckets.set(k, (buckets.get(k) || 0) + 1); }
    const keys = [...buckets.keys()].sort((a, b) => a - b);
    if (!keys.length) return '<div class="muted">No rank data.</div>';
    const arr = []; for (let k = keys[0]; k <= keys[keys.length - 1]; k++) arr.push([k, buckets.get(k) || 0]);
    const W = 360, H = 160, mx = Math.max(...arr.map(a => a[1])), bw = (W - 20) / arr.length;
    const sp = S.sel && M.playersById.get(S.sel);
    const selRank = sp && sp.ranking != null ? Math.floor(sp.ranking) : null;
    let s = `<svg viewBox="0 0 ${W} ${H + 20}" width="100%">`;
    arr.forEach(([k, c], i) => { const h = c / mx * (H - 10); s += `<rect x="${10 + i * bw}" y="${H - h}" width="${Math.max(1, bw - 1)}" height="${h}" fill="${k === selRank ? '#ffffff' : k >= 30 ? '#bc8cff' : '#58a6ff'}" opacity="0.8"><title>${esc(rankLabel(k))}: ${c} players</title></rect>`; });
    const step = Math.max(1, Math.ceil(arr.length / 8));
    arr.forEach(([k], i) => { if (i % step === 0) s += `<text x="${10 + i * bw + bw / 2}" y="${H + 14}" text-anchor="middle">${esc(rankLabel(k))}</text>`; });
    return s + `</svg><div class="muted small">Current OGS ranks: kyu in blue, dan in violet${selRank != null ? ', selected player in white' : ''}.</div>`;
  }
  function countryBars(M) {
    const c = new Map(); for (const p of M.players) { const k = p.country || '??'; c.set(k, (c.get(k) || 0) + 1); }
    const arr = [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12); const mx = arr.length ? arr[0][1] : 1;
    return `<div class="small">${arr.map(([k, v]) => `<div style="display:flex;align-items:center;gap:8px;margin:3px 0"><span style="width:100px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis" title="${esc(countryName(k))}">${flag(k)} ${esc(String(k).toUpperCase())}</span><div style="flex:1;background:rgba(255,255,255,.04);border-radius:3px"><div style="width:${(v / mx * 100).toFixed(1)}%;background:#58a6ff;height:12px;border-radius:3px;opacity:.75"></div></div><span class="muted" style="width:44px;text-align:right">${v}</span></div>`).join('')}</div><div class="muted small">${c.size} countries/regions, using OGS country codes (some are custom).</div>`;
  }
  function highlights(M) {
    const fin = [...M.games.values()].filter(g => g.ended && g.round != null && g.started);
    const totalGames = M.rounds ? M.rounds.reduce((s, r) => s + r.m.length, 0) : 0;
    let s = '';
    if (!fin.length) s += '<div class="muted">No finished games loaded yet.</div>';
    else {
      const top = f => fin.slice().sort((a, b) => f(b) - f(a))[0];
      const longest = top(g => g.ended - g.started), most = top(g => g.moves.length);
      const decisive = fin.filter(g => g.moves.length >= 30);
      const quick = decisive.length ? decisive.slice().sort((a, b) => (a.ended - a.started) - (b.ended - b.started))[0] : null;
      const both = fin.filter(bothPlayedAStone);
      const shortestBoth = both.length ? both.slice().sort((a, b) => a.moves.length - b.moves.length || (a.ended - a.started) - (b.ended - b.started))[0] : null;
      const resigns = fin.map(g => ({ g, who: resignedBy(g) })).filter(x => x.who);
      const fewestResign = resigns.length ? resigns.slice().sort((a, b) => a.g.moves.length - b.g.moves.length || a.g.ended - b.g.ended)[0] : null;
      const upsetOf = g => { const w = OGS.gameWinner(g); if (w !== 'black' && w !== 'white' || !OGS.countsForUpsets(M, g)) return -99; /* annulled games: not an upset (1.5.2) */ const Wr = OGS.sideRank(M, g[w]).rank, Lr = OGS.sideRank(M, g[w === 'black' ? 'white' : 'black']).rank; return (Lr != null && Wr != null) ? Math.floor(Lr) - Math.floor(Wr) : -99; };
      const upset = top(upsetOf), ug = upsetOf(upset);
      const maxMove = g => g.moves.reduce((m, x) => Math.max(m, x[2]), 0);
      const slowMove = top(maxMove);
      const outcomes = {}; fin.forEach(g => { const k = /point/.test(g.outcome || '') ? 'Counted' : (g.outcome || 'Other'); outcomes[k] = (outcomes[k] || 0) + 1; });
      const card = (t, g, v, sub) => g ? `<div class="hl" data-game="${Number(g.id)}"><div class="t">${esc(t)}</div><div class="v">${esc(v)}</div><div class="small muted">${esc(g.black.username)} vs ${esc(g.white.username)} · R${esc(g.round)}${sub ? ' · ' + esc(sub) : ''}</div></div>` : '';
      const uw = OGS.gameWinner(upset);
      const annT = OGS.annulledTally(M, fin);
      s += `<div class="muted small" style="margin-bottom:8px">From the ${fmtInt(fin.length)} finished games loaded so far, out of ${fmtInt(totalGames)} in the tournament. More appear here as they are cached. Click a card to see the board.${annT.out ? ` The biggest upset leaves out ${fmtInt(annT.out)} game${annT.out === 1 ? '' : 's'} annulled on OGS.` : ''}</div><div class="hl-grid">
        ${card('Longest game', longest, fmtDur(longest.ended - longest.started), `${longest.moves.length} moves`)}
        ${card('Most moves', most, most.moves.length + ' moves', fmtDur(most.ended - most.started))}
        ${quick ? card('Quickest game (30+ moves)', quick, fmtDur(quick.ended - quick.started), quick.outcome) : ''}
        ${shortestBoth ? card('Shortest game where both players played at least one stone', shortestBoth, `${shortestBoth.moves.length} moves`, fmtDur(shortestBoth.ended - shortestBoth.started)) : ''}
        ${fewestResign ? card('Fewest moves until a resignation', fewestResign.g, `${fewestResign.g.moves.length} moves`, `${fewestResign.g[fewestResign.who].username} resigned · ${fmtDate(fewestResign.g.ended)}`) : ''}
        ${ug > 0 ? card('Biggest upset', upset, `${ug} rank${ug === 1 ? '' : 's'} apart`, `${rankLabel(OGS.sideRank(M, upset[uw]).rank)} beat ${rankLabel(OGS.sideRank(M, upset[uw === 'black' ? 'white' : 'black']).rank)}`) : ''}
        ${card('Slowest single move', slowMove, fmtDur(maxMove(slowMove)), 'often a vacation')}
        <div class="hl"><div class="t">How games ended</div><div class="v" style="font-size:.95rem">${Object.entries(outcomes).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(k)} ${(v / fin.length * 100).toFixed(0)}%`).join(' · ')}</div></div></div>`;
    }
    return s;
  }
