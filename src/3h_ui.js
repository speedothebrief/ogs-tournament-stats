  /* ---------- round dashboard: the same kinds of panels the tournament director posts on the forum ----------
     The numbers come from OGS.roundDashboard / playersGoneDashboard (see the definitions there); this file only draws them.
     Everything is computed from the round tables and the compact game list in one pass, memoised per (round, games loaded). */
  const DC = { black: '#6b7686', white: '#e6edf3', open: '#3fb950', dq: '#f85149', wd: '#d29922', play: '#3fb950', blue: '#58a6ff' };
  const PCT_LABELS = ['0%', '≤10', '≤20', '≤30', '≤40', '≤50', '≤60', '≤70', '≤80', '≤90', '<100', '100%'];
  const dcSvg = (W, H, label) => `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}">`;
  const dcCell = (title, inner, note, wide) => `<div class="dc${wide ? ' dc-wide' : ''}"><h3>${esc(title)}</h3>${inner}${note ? `<div class="muted small dc-note">${esc(note)}</div>` : ''}</div>`;
  const dcPct = (v, t) => t ? (v / t * 100).toFixed(1) + '%' : '';
  function dcTicks(t0, nb, X, y) { // four date labels along the bottom
    let s = '';
    for (let i = 0; i < 4; i++) { const k = Math.round((nb - 1) * i / 3); s += `<text x="${X(k)}" y="${y}" text-anchor="${i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}">${esc(fmtDate(t0 + k * OGS.DAY, 'month'))}</text>`; }
    return s;
  }
  function pieSVG(parts, total) {
    const R = 58, cx = 66, cy = 70; let a0 = -Math.PI / 2, s = dcSvg(360, 140, 'Games pie chart');
    const live = parts.filter(p => p.v > 0);
    if (live.length === 1) s += `<circle cx="${cx}" cy="${cy}" r="${R}" fill="${live[0].c}"/>`;
    else for (const p of live) {
      const a1 = a0 + 2 * Math.PI * p.v / total, x0 = cx + R * Math.cos(a0), y0 = cy + R * Math.sin(a0), x1 = cx + R * Math.cos(a1), y1 = cy + R * Math.sin(a1);
      s += `<path d="M${cx},${cy} L${x0.toFixed(1)},${y0.toFixed(1)} A${R},${R} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1.toFixed(1)},${y1.toFixed(1)} Z" fill="${p.c}" stroke="#1a2332" stroke-width="1"><title>${esc(p.l)}: ${fmtInt(p.v)} (${dcPct(p.v, total)})</title></path>`;
      a0 = a1;
    }
    parts.forEach((p, i) => { const y = 34 + i * 26; s += `<rect x="150" y="${y - 10}" width="12" height="12" rx="2" fill="${p.c}"/><text x="168" y="${y}" style="fill:#e6edf3;font-size:12px">${esc(p.l)}</text><text x="168" y="${y + 12}">${fmtInt(p.v)} · ${dcPct(p.v, total)}</text>`; });
    return s + '</svg>';
  }
  function areaSVG(sr, total, hasTie) {
    const W = 360, H = 170, l = 36, r = 8, t = 8, b = 22, nb = sr.nb, stride = Math.max(1, Math.ceil(nb / 320));
    const X = i => l + (nb > 1 ? i / (nb - 1) : 0.5) * (W - l - r), Y = v => t + (1 - v / total) * (H - t - b);
    const idxs = []; for (let i = 0; i < nb; i += stride) idxs.push(i); if (idxs[idxs.length - 1] !== nb - 1) idxs.push(nb - 1);
    const cb = new Float32Array(nb), cw = new Float32Array(nb), ct = new Float32Array(nb); let a = 0, w = 0, tt = 0;
    for (let i = 0; i < nb; i++) { a += sr.black[i]; w += sr.white[i]; tt += sr.tie[i]; cb[i] = a; cw[i] = a + w; ct[i] = a + w + tt; }
    const band = (lo, hi, c, name) => {
      let d = ''; idxs.forEach((i, k) => { d += `${k ? 'L' : 'M'}${X(i).toFixed(1)},${Y(hi(i)).toFixed(1)}`; });
      for (let k = idxs.length - 1; k >= 0; k--) d += `L${X(idxs[k]).toFixed(1)},${Y(lo(idxs[k])).toFixed(1)}`;
      return `<path d="${d}Z" fill="${c}" opacity="0.92"><title>${esc(name)}</title></path>`;
    };
    let s = dcSvg(W, H, 'Games progress over time');
    s += band(() => 0, i => cb[i], DC.black, 'Black won') + band(i => cb[i], i => cw[i], DC.white, 'White won');
    if (hasTie) s += band(i => cw[i], i => ct[i], DC.wd, 'Tied');
    s += band(i => ct[i], () => total, DC.open, 'In progress');
    for (const v of [0, total / 2, total]) s += `<line x1="${l}" x2="${W - r}" y1="${Y(v)}" y2="${Y(v)}" stroke="#2d3a4d" stroke-dasharray="2 3"/><text x="${l - 4}" y="${Y(v) + 4}" text-anchor="end">${fmtInt(Math.round(v))}</text>`;
    return s + dcTicks(sr.t0, nb, X, H - 6) + '</svg>';
  }
  function linesSVG(lines, t0, nb, label) {
    const W = 360, H = 150, l = 36, r = 30, t = 10, b = 22, stride = Math.max(1, Math.ceil(nb / 320));
    let ymax = 0; for (const ln of lines) for (let i = 0; i < nb; i++) if (ln.a[i] > ymax) ymax = ln.a[i];
    ymax = ymax > 0 ? ymax * 1.08 : 1;
    const X = i => l + (nb > 1 ? i / (nb - 1) : 0.5) * (W - l - r), Y = v => t + (1 - v / ymax) * (H - t - b);
    const fmtY = v => ymax >= 20 ? fmtInt(Math.round(v)) : (Math.round(v * 10) / 10).toString();
    let s = dcSvg(W, H, label);
    for (const v of [0, ymax / 2, ymax]) s += `<line x1="${l}" x2="${W - r}" y1="${Y(v)}" y2="${Y(v)}" stroke="#2d3a4d" stroke-dasharray="2 3"/><text x="${l - 4}" y="${Y(v) + 4}" text-anchor="end">${fmtY(v)}</text>`;
    for (const ln of lines) {
      let d = ''; for (let i = 0; i < nb; i += stride) d += `${d ? 'L' : 'M'}${X(i).toFixed(1)},${Y(ln.a[i]).toFixed(1)}`;
      d += `L${X(nb - 1).toFixed(1)},${Y(ln.a[nb - 1]).toFixed(1)}`;
      s += `<path d="${d}" fill="none" stroke="${ln.c}" stroke-width="2"><title>${esc(ln.name)}</title></path><text x="${X(nb - 1) + 3}" y="${Y(ln.a[nb - 1]) + 4}" style="fill:${ln.c}">${fmtY(ln.a[nb - 1])}</text>`;
    }
    return s + dcTicks(t0, nb, X, H - 6) + '</svg>';
  }
  function bubblesSVG(parts, total) { // three circles whose areas are proportional to the counts
    const W = 360, H = 160, gap = 10, maxR = 62, mx = Math.max(...parts.map(p => p.v), 1);
    let rad = parts.map(p => p.v > 0 ? Math.max(8, Math.sqrt(p.v / mx) * maxR) : 0);
    const need = rad.reduce((s, x) => s + 2 * x, 0) + gap * 2; if (need > W - 10) rad = rad.map(x => x * (W - 10) / need);
    let x = (W - (rad.reduce((s, q) => s + 2 * q, 0) + gap * 2)) / 2, s = dcSvg(W, H, 'Players by status');
    parts.forEach((p, i) => {
      const R = rad[i], cx = x + R, cy = H - 34 - R;
      if (R) s += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${R.toFixed(1)}" fill="${p.c}" opacity="0.9"><title>${esc(p.l)}: ${fmtInt(p.v)} (${dcPct(p.v, total)})</title></circle><text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" style="fill:#fff;font-weight:600;font-size:${R > 20 ? 12 : 10}px">${fmtInt(p.v)}</text>`;
      s += `<text x="${cx.toFixed(1)}" y="${H - 14}" text-anchor="middle" style="fill:${p.c}">${esc(p.l)}</text><text x="${cx.toFixed(1)}" y="${H - 2}" text-anchor="middle">${dcPct(p.v, total)}</text>`;
      x += 2 * R + gap;
    });
    return s + '</svg>';
  }
  function perfGridSVG(d) {
    const nx = d.maxAsg + 1, cell = Math.max(14, Math.min(28, Math.floor(300 / nx))), ch = Math.min(cell, 20), l = 34, t = 22, W = l + nx * cell + 8, H = t + nx * ch + 34;
    const cx = w => l + (w + 0.5) * cell, cy = c => t + (nx - 1 - c + 0.5) * ch;
    let s = dcSvg(W, H, 'Games performance: completed games against won games');
    for (let i = 0; i < nx; i++) s += `<text x="${l - 6}" y="${cy(i) + 4}" text-anchor="end">${i}</text><text x="${cx(i)}" y="${t + nx * ch + 12}" text-anchor="middle">${i}</text>`;
    const items = [...d.perf.entries()].sort((a, b) => b[1] - a[1]);
    for (const [k, n] of items) {
      const c = Math.floor(k / 1000), w = k % 1000, R = Math.max(2.5, Math.sqrt(n / d.maxPerf) * Math.min(cell, ch * 1.25) * 0.5), hue = 210 - 185 * (d.maxAsg ? w / d.maxAsg : 0);
      s += `<circle cx="${cx(w)}" cy="${cy(c)}" r="${R.toFixed(1)}" fill="hsl(${hue.toFixed(0)},65%,55%)" opacity="0.88"><title>${w} won of ${c} completed: ${fmtInt(n)} player${n === 1 ? '' : 's'}</title></circle>`;
      if (R >= 8) s += `<text x="${cx(w)}" y="${cy(c) + 3}" text-anchor="middle" style="fill:#0f1419;font-size:${R > 12 ? 10 : 8}px;font-weight:600">${fmtInt(n)}</text>`;
      else s += `<text x="${(cx(w) + R + 2).toFixed(1)}" y="${cy(c) + 3}" style="font-size:8px">${fmtInt(n)}</text>`;
    }
    return s + `<text x="${l + nx * cell / 2}" y="${H - 4}" text-anchor="middle">Won games</text><text x="${l}" y="11" style="font-size:10px">Completed games</text></svg>`;
  }
  function perfIndexSVG(d) {
    const m = d.maxAsg, W = 360, H = 170, l = 34, r = 10, t = 14, b = 40, n = 2 * m + 1;
    let ymax = 1; for (const v of d.diff.values()) if (v > ymax) ymax = v;
    const X = k => l + k / (n - 1 || 1) * (W - l - r), Y = v => t + (1 - v / ymax) * (H - t - b);
    let s = dcSvg(W, H, 'Performance index: players by wins minus losses'), path = '';
    for (let k = 0; k < n; k++) path += `${k ? 'L' : 'M'}${X(k).toFixed(1)},${Y(d.diff.get(k - m) || 0).toFixed(1)}`;
    s += `<line x1="${X(m)}" x2="${X(m)}" y1="${t}" y2="${H - b}" stroke="#2d3a4d" stroke-dasharray="3 3"/><path d="${path}" fill="none" stroke="#8b9bb4" stroke-width="1.5"/>`;
    for (let k = 0; k < n; k++) {
      const v = d.diff.get(k - m) || 0; if (!v) continue;
      s += `<circle cx="${X(k).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="3" fill="hsl(${(210 - 185 * k / (n - 1)).toFixed(0)},65%,55%)"><title>${k - m >= 0 ? '+' : ''}${k - m}: ${fmtInt(v)} player${v === 1 ? '' : 's'}</title></circle>`;
      if (n <= 27 || v >= ymax * 0.5) s += `<text x="${X(k).toFixed(1)}" y="${(Y(v) - 6).toFixed(1)}" text-anchor="middle" style="font-size:9px">${fmtInt(v)}</text>`;
    }
    const step = n > 25 ? 4 : 2;
    for (let k = 0; k < n; k += 1) if ((k - m) % step === 0) s += `<text x="${X(k).toFixed(1)}" y="${H - b + 13}" text-anchor="middle">${k - m}</text>`;
    return s + `<text x="${(l + W - r) / 2}" y="${H - 4}" text-anchor="middle">Difference between wins and losses</text></svg>`;
  }
  function histSVG(bins, total, label) {
    const W = 360, H = 165, l = 8, t = 16, b = 38, bw = (W - l - 8) / bins.length; let mx = 1; for (const v of bins) if (v > mx) mx = v;
    const h = v => v ? Math.max(2, Math.sqrt(v / mx) * (H - t - b)) : 0; // square-root scale so the small bars stay visible next to a huge one
    let s = dcSvg(W, H, label);
    bins.forEach((v, i) => {
      const x = l + i * bw, y = H - b - h(v), c = i === bins.length - 1 ? DC.open : i === 0 ? DC.dq : DC.blue;
      s += `<rect x="${(x + 1).toFixed(1)}" y="${y.toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${h(v).toFixed(1)}" fill="${c}" opacity="0.85"><title>${PCT_LABELS[i]}${i && i < bins.length - 1 ? '%' : ''}: ${fmtInt(v)}</title></rect>`;
      if (v) s += `<text x="${(x + bw / 2).toFixed(1)}" y="${(y - 3).toFixed(1)}" text-anchor="middle" style="font-size:9px">${fmtInt(v)}</text>`;
      s += `<text x="${(x + bw / 2).toFixed(1)}" y="${H - b + 12}" text-anchor="middle" style="font-size:8.5px">${PCT_LABELS[i]}</text>`;
    });
    return s + `<text x="${W / 2}" y="${H - 12}" text-anchor="middle" style="font-size:9px">% of games completed</text><text x="${W / 2}" y="${H - 1}" text-anchor="middle" style="font-size:8px">bar height is on a square-root scale</text></svg>`;
  }
  function topRanksHtml(M) {
    const st = standingsSorted(M); if (!st.length) return '';
    const groups = []; // players with the same points are shown together, like the director's "top ranks" panel
    for (let i = 0; i < st.length && groups.length < 5 + 1; i++) {
      const p = st[i], pts = p.points == null ? null : p.points, g = groups[groups.length - 1];
      if (g && g.pts === pts && pts != null) g.ps.push(p); else groups.push({ pts, rank: p.trank || (i + 1), ps: [p] });
    }
    return `<table class="dc-ranks"><thead><tr><th>Rank</th><th>Pts</th><th>Player${''}</th></tr></thead><tbody>${groups.slice(0, 5).map(g => `<tr><td class="rk">${g.rank}${g.ps.length > 1 ? '–' + (g.rank + g.ps.length - 1) : ''}</td><td>${g.pts == null ? '' : esc(String(g.pts))}</td><td>${g.ps.slice(0, 6).map(p => plink(p.id, p.username)).join(', ')}${g.ps.length > 6 ? ` <span class="muted">+${g.ps.length - 6} more</span>` : ''}</td></tr>`).join('')}</tbody></table>`;
  }
  function dashDefaultRound(M) {
    const ok = n => M.rounds.some(r => r.n === n && r.m.length);
    if (M.currentRound != null && ok(M.currentRound)) return M.currentRound;
    for (let i = M.rounds.length - 1; i >= 0; i--) if (M.rounds[i].m.length) return M.rounds[i].n;
    return null;
  }
  function renderDash() {
    const M = S.M, el = $('sec-dash'); if (!el) return;
    if (!M || !M.rounds || !M.rounds.some(r => r.m.length)) { el.classList.add('hidden'); return; }
    let n = S.dashRound; if (n == null || !M.rounds.some(r => r.n === n && r.m.length)) n = dashDefaultRound(M);
    const key = [n, M.games.size, M.players ? M.players.length : -1, M.rounds.length, M.now | 0].join('|');
    if (!S.dashMemo || S.dashMemo.key !== key) S.dashMemo = { key, d: OGS.roundDashboard(M, n, M.now || Date.now()), g: M.players ? OGS.playersGoneDashboard(M, M.now || Date.now()) : null };
    const d = S.dashMemo.d, g = S.dashMemo.g; if (!d) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    const chips = M.rounds.filter(r => r.m.length).map(r => `<span class="round-chip${r.n === n ? ' active' : ''}" data-dround="${r.n}">Round ${r.n}</span>`).join('');
    const cells = [];
    const done = d.B + d.W + d.T;
    cells.push(dcCell(`Games · round ${n}`, pieSVG([{ v: d.open, c: DC.open, l: 'In progress' }, { v: d.B, c: DC.black, l: 'Black won' }, { v: d.W, c: DC.white, l: 'White won' }].concat(d.T ? [{ v: d.T, c: DC.wd, l: 'Tied' }] : []), d.total) + `<div class="dc-total">Total <b>${fmtInt(d.total)}</b></div>`,
      'From the round table: every game in this round, by result.'));
    const sr = d.series;
    if (sr) cells.push(dcCell('Games progress', areaSVG(sr, d.total, d.T > 0) + `<div class="legend"><span><i style="background:${DC.open}"></i>in progress</span><span><i style="background:${DC.black}"></i>black won</span><span><i style="background:${DC.white}"></i>white won</span></div>`,
      `History of the pie: games finished by day since the round started${sr.undated ? `. Dates are known for ${fmtInt(sr.dated)} of ${fmtInt(done)} finished games so far; the rest show as in progress until they load` : ''}.`));
    if (g) {
      cells.push(dcCell('Players', bubblesSVG([{ v: g.dq, c: DC.dq, l: 'Disqualified' }, { v: g.withdrew, c: DC.wd, l: 'Resigned' }, { v: g.playing, c: DC.play, l: 'Playing' }], g.total) + `<div class="dc-total">Total <b>${fmtInt(g.total)}</b> · <b>${fmtInt(d.involved)}</b> in round ${n}</div>`,
        'Whole tournament, from the players list: disqualified, resigned from the tournament (not also disqualified), and everyone else. OGS gives the current status only.'));
      if (g.series) {
        const gs = g.series;
        cells.push(dcCell('Players gone', linesSVG([{ a: gs.dqCum, c: DC.dq, name: 'Disqualified' }, { a: gs.wdCum, c: DC.wd, name: 'Resigned' }], gs.t0, gs.nb, 'Players gone over time') + `<div class="legend"><span><i style="background:${DC.dq}"></i>disqualified</span><span><i style="background:${DC.wd}"></i>resigned</span></div>`,
          `Cumulative. OGS does not say when a player left, so this dates them by their first game lost on time (disqualified) or by resignation (resigned) among loaded games: ${fmtInt(gs.dqDated)} of ${fmtInt(g.dq)} and ${fmtInt(gs.wdDated)} of ${fmtInt(g.withdrew)} placed so far. An approximation.`));
        cells.push(dcCell('Players gone, daily average', linesSVG([{ a: gs.dqAvg, c: DC.dq, name: 'Disqualified per day' }, { a: gs.wdAvg, c: DC.wd, name: 'Resigned per day' }], gs.t0, gs.nb, 'Players gone per day') + `<div class="legend"><span><i style="background:${DC.dq}"></i>disqualified</span><span><i style="background:${DC.wd}"></i>resigned</span></div>`,
          'Players per day, averaged over the previous 7 days. Same approximate dates as above.'));
      }
    }
    const top = topRanksHtml(M);
    if (top) cells.push(dcCell('Top leaderboard ranks', top, 'Current standing. Players on the same points are shown together, with the ranks they cover.'));
    if (d.maxAsg >= 2) {
      cells.push(dcCell('Games performance', perfGridSVG(d), `One bubble per (won, completed) pair in round ${n}; its size and number are the players. Ties are completed but not won.`));
      cells.push(dcCell('Performance index', perfIndexSVG(d), 'Players by wins minus losses over their completed games in this round (players with no completed game are left out).'));
    }
    cells.push(dcCell('Completed games per player', histSVG(d.playerBins, d.involved, 'Players by percent of their games completed') + `<div class="dc-total">Total <b>${fmtInt(d.involved)}</b> players</div>`,
      'Completed games divided by the games that player has in this round.'));
    if (d.groups) cells.push(dcCell('Completed games per group', histSVG(d.groups.bins, d.groups.count, 'Groups by percent of their games completed') + `<div class="dc-total">Total <b>${fmtInt(d.groups.count)}</b> groups · ${fmtInt(d.groups.allDone)} finished · ${fmtInt(d.groups.none)} with none finished</div>`,
      'A group is a set of players who play each other this round (found from the pairings; OGS does not list groups). Percent = its completed games over all its games.'));
    if (sr) cells.push(dcCell('Completed games, daily average', linesSVG([{ a: sr.avg, c: DC.wd, name: 'Games completed per day' }], sr.t0, sr.nb, 'Games completed per day'),
      `Games finished per day in round ${n}, averaged over the previous 7 days.`));
    el.innerHTML = `<h2>Round dashboard</h2><div class="round-chips" style="margin:6px 0 12px">${chips}</div><div class="dash">${cells.join('')}</div>`;
  }
