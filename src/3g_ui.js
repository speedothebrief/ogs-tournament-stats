  /* ---------- trophies ---------- */
  const MIN_AVG_MOVES = 20;
  const COUNTRY_TZ = {
    us: 'America/New_York', ca: 'America/Toronto', mx: 'America/Mexico_City',
    gb: 'Europe/London', uk: 'Europe/London', ie: 'Europe/Dublin',
    fr: 'Europe/Paris', de: 'Europe/Berlin', nl: 'Europe/Amsterdam', be: 'Europe/Brussels',
    es: 'Europe/Madrid', it: 'Europe/Rome', pt: 'Europe/Lisbon', ch: 'Europe/Zurich',
    at: 'Europe/Vienna', se: 'Europe/Stockholm', no: 'Europe/Oslo', dk: 'Europe/Copenhagen',
    fi: 'Europe/Helsinki', pl: 'Europe/Warsaw', cz: 'Europe/Prague', hu: 'Europe/Budapest',
    ro: 'Europe/Bucharest', bg: 'Europe/Sofia', gr: 'Europe/Athens', tr: 'Europe/Istanbul',
    ua: 'Europe/Kyiv', ru: 'Europe/Moscow', by: 'Europe/Minsk',
    sk: 'Europe/Bratislava', si: 'Europe/Ljubljana', hr: 'Europe/Zagreb', rs: 'Europe/Belgrade',
    ba: 'Europe/Sarajevo', mk: 'Europe/Skopje', al: 'Europe/Tirana', md: 'Europe/Chisinau',
    lt: 'Europe/Vilnius', lv: 'Europe/Riga', ee: 'Europe/Tallinn', is: 'Atlantic/Reykjavik',
    lu: 'Europe/Luxembourg', mt: 'Europe/Malta', cy: 'Asia/Nicosia',
    jp: 'Asia/Tokyo', kr: 'Asia/Seoul', cn: 'Asia/Shanghai', tw: 'Asia/Taipei',
    hk: 'Asia/Hong_Kong', mo: 'Asia/Macau', sg: 'Asia/Singapore', in: 'Asia/Kolkata',
    th: 'Asia/Bangkok', vn: 'Asia/Ho_Chi_Minh', id: 'Asia/Jakarta', my: 'Asia/Kuala_Lumpur',
    ph: 'Asia/Manila', mn: 'Asia/Ulaanbaatar', kz: 'Asia/Almaty', uz: 'Asia/Tashkent',
    kg: 'Asia/Bishkek', ge: 'Asia/Tbilisi', am: 'Asia/Yerevan', az: 'Asia/Baku',
    ir: 'Asia/Tehran', il: 'Asia/Jerusalem', sa: 'Asia/Riyadh', ae: 'Asia/Dubai',
    au: 'Australia/Sydney', nz: 'Pacific/Auckland',
    br: 'America/Sao_Paulo', ar: 'America/Argentina/Buenos_Aires', cl: 'America/Santiago',
    co: 'America/Bogota', pe: 'America/Lima', ve: 'America/Caracas', uy: 'America/Montevideo',
    py: 'America/Asuncion', bo: 'America/La_Paz', ec: 'America/Guayaquil',
    cr: 'America/Costa_Rica', pa: 'America/Panama', gt: 'America/Guatemala',
    cu: 'America/Havana', do: 'America/Santo_Domingo', pr: 'America/Puerto_Rico',
    za: 'Africa/Johannesburg', eg: 'Africa/Cairo', ma: 'Africa/Casablanca',
    tn: 'Africa/Tunis', dz: 'Africa/Algiers', ng: 'Africa/Lagos', ke: 'Africa/Nairobi'
  };
  function scoredMargin(g) {
    const m = String(g.outcome || '').match(/^([\d.]+)\s*points?$/i);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) ? n : null;
  }
  function tzFor(id) {
    const cc = String(playerCountry(id) || '').toLowerCase();
    return COUNTRY_TZ[cc] || null;
  }
  /* Per-game move statistics for the trophies. A finished game never changes, so each game's moves are scanned
     once and remembered; rendering the trophies again as more games stream in only adds up the remembered numbers. */
  const MOVE_STATS = new WeakMap();
  function gameMoveStats(g, tzb, tzw) {
    const c = MOVE_STATS.get(g);
    if (c && c.tzb === tzb && c.tzw === tzw) return c;
    const mb = { n: 0, t: 0 }, mw = { n: 0, t: 0 }, owlN = new Map(), weekN = new Map();
    forEachMove(g, mv => {
      const bucket = mv.color === 'black' ? mb : mw;
      if (mv.dur > 0) { bucket.n++; bucket.t += mv.dur; }
      const id = mv.player && mv.player.id;
      const tz = mv.color === 'black' ? tzb : tzw;
      if (tz) {
        const lp = OGS.localParts(mv.t, tz);
        if (lp && lp.hour >= 0 && lp.hour < 5) owlN.set(id, (owlN.get(id) || 0) + 1);
      }
      const wdz = tz || 'UTC';
      const lpw = OGS.localParts(mv.t, wdz);
      if (lpw && lpw.weekend) { const w = weekN.get(id); if (w) w.n++; else weekN.set(id, { n: 1, tz: wdz }); }
    });
    const out = { tzb, tzw, mb, mw, owlN, weekN };
    MOVE_STATS.set(g, out);
    return out;
  }
  function topBy(map, n, dir) {
    return [...map.values()].sort((a, b) => dir * (a.value - b.value)).slice(0, n);
  }
  function bumpMax(map, id, value, extra) {
    if (id == null || value == null || !Number.isFinite(value)) return;
    const cur = map.get(id);
    if (!cur || value > cur.value) map.set(id, Object.assign({ id, value }, extra));
  }
  function bumpAdd(map, id, add, extra) {
    if (id == null || !add) return;
    const cur = map.get(id) || Object.assign({ id, value: 0 }, extra);
    cur.value += add;
    if (extra) Object.assign(cur, extra);
    map.set(id, cur);
  }
  function renderTrophies() {
    const M = S.M, el = $('sec-trophies');
    if (!el) return;
    if (!M || !M.t) { el.innerHTML = '<h2>Trophies</h2><div class="muted">Load a tournament to see who is in the running.</div>'; return; }
    const fin = [...M.games.values()].filter(g => g.ended && g.moves && g.started);
    const totalGames = M.rounds ? M.rounds.reduce((s, r) => s + r.m.length, 0) : 0;
    const avg = new Map(), owl = new Map(), week = new Map(), marathon = new Map();
    const upset = new Map(), slayer = new Map(), photo = new Map(), slide = new Map();
    for (const g of fin) {
      const tzb = tzFor(g.black.id), tzw = tzFor(g.white.id);
      const { mb, mw, owlN, weekN } = gameMoveStats(g, tzb, tzw);
      for (const [id, n] of owlN) bumpAdd(owl, id, n, { gid: g.id });
      for (const [id, w] of weekN) bumpAdd(week, id, w.n, { gid: g.id, tz: w.tz });
      if (mb.n) { const e = avg.get(g.black.id) || { id: g.black.id, n: 0, t: 0 }; e.n += mb.n; e.t += mb.t; avg.set(g.black.id, e); }
      if (mw.n) { const e = avg.get(g.white.id) || { id: g.white.id, n: 0, t: 0 }; e.n += mw.n; e.t += mw.t; avg.set(g.white.id, e); }
      bumpMax(marathon, g.black.id, g.moves.length, { gid: g.id });
      bumpMax(marathon, g.white.id, g.moves.length, { gid: g.id });
      const w = OGS.gameWinner(g);
      if (w === 'black' || w === 'white') {
        const Wn = g[w], Ls = g[w === 'black' ? 'white' : 'black'];
        const Lr = OGS.sideRank(M, Ls).rank, Wr = OGS.sideRank(M, Wn).rank;
        const gap = (Lr != null && Wr != null) ? Math.floor(Lr) - Math.floor(Wr) : null;
        if (gap != null && gap >= 1 && OGS.countsForUpsets(M, g)) { // annulled games do not count as upsets (1.5.2)
          bumpMax(upset, Wn.id, gap, { gid: g.id, beaten: Ls.username });
          bumpAdd(slayer, Wn.id, 1, { gid: g.id });
        }
        const margin = scoredMargin(g);
        if (margin != null) {
          const rec = { gid: g.id, beaten: Ls.username };
          bumpMax(photo, Wn.id, -margin, rec); // more negative = narrower; store value as margin later
          // We'll invert: keep smallest margin as "best" by storing -margin as value for sort desc
          bumpMax(slide, Wn.id, margin, rec);
        }
      }
    }
    // photo was stored as -margin so larger value = narrower win; convert label from -value
    const photoTop = topBy(photo, 3, -1).map(x => Object.assign({}, x, { value: -x.value }));
    const slow = [...avg.values()].filter(e => e.n >= MIN_AVG_MOVES).map(e => ({ id: e.id, value: e.t / e.n, n: e.n }));
    const last = new Map();
    if (M.prediction && M.prediction.games) {
      for (const g of M.prediction.games) {
        const gm = g.h && g.h.game;
        if (!gm) continue;
        bumpMax(last, gm.black.id, g.pLast, { gid: gm.id });
        bumpMax(last, gm.white.id, g.pLast, { gid: gm.id });
      }
    }
    const globe = new Map(), wall = new Map();
    if (S.records) {
      for (const rec of S.records.values()) {
        const countries = new Set();
        const finished = [];
        for (const rd of (M.rounds || [])) {
          for (const x of (rec.byRound.get(rd.n) || [])) {
            if (x.bye || x.res === 'o') continue;
            const opp = M.playersById.get(x.opp) || M.fulls.get(x.opp);
            if (opp && opp.country) {
              const cc = String(opp.country).toLowerCase();
              if (cc && cc !== '??' && !cc.startsWith('_') && !FLAG_SPECIAL.has(cc)) countries.add(cc);
            }
            const g = M.games.get(x.gid);
            finished.push({ res: x.res, t: (g && g.ended) || (rd.n * 1e15 + (x.gid || 0)), gid: x.gid });
          }
        }
        if (countries.size) globe.set(rec.id, { id: rec.id, value: countries.size });
        finished.sort((a, b) => a.t - b.t);
        let best = 0, cur = 0, bestGid = null, curGid = null;
        for (const g of finished) {
          if (g.res === 'l') { cur = 0; curGid = null; }
          else if (g.res === 'w' || g.res === 't') {
            cur++; curGid = g.gid;
            if (cur > best) { best = cur; bestGid = curGid; }
          }
        }
        if (best > 0) wall.set(rec.id, { id: rec.id, value: best, gid: bestGid });
      }
    }

    const items = [
      { icon: '🐢', title: 'Slowest Player', desc: 'Longest average time per move (at least ' + MIN_AVG_MOVES + ' moves).', rows: slow.slice().sort((a, b) => b.value - a.value).slice(0, 3), fmt: v => fmtDur(v) + ' per move', needGames: true },
      { icon: '⚡', title: 'Fastest Player', desc: 'Shortest average time per move (at least ' + MIN_AVG_MOVES + ' moves).', rows: slow.slice().sort((a, b) => a.value - b.value).slice(0, 3), fmt: v => fmtDur(v) + ' per move', needGames: true },
      { icon: '💥', title: 'Biggest Upset', desc: 'Largest rank gap in a win against a stronger player (games annulled on OGS do not count).', rows: topBy(upset, 3, -1), fmt: (v, r) => v + ' rank' + (v === 1 ? '' : 's') + ' stronger' + (r.beaten ? ', beat ' + r.beaten : ''), needGames: true },
      { icon: '📸', title: 'Photo Finish', desc: 'Narrowest win by points.', rows: photoTop, fmt: v => v + ' point' + (v === 1 ? '' : 's'), needGames: true },
      { icon: '🏔️', title: 'Landslide', desc: 'Biggest win by points.', rows: topBy(slide, 3, -1), fmt: v => v + ' point' + (v === 1 ? '' : 's'), needGames: true },
      { icon: '🏃', title: 'Marathon', desc: 'Most moves in a single game.', rows: topBy(marathon, 3, -1), fmt: v => fmtInt(v) + ' moves', needGames: true },
      { icon: '⚔️', title: 'Giant Slayer', desc: 'Most wins against stronger players (games annulled on OGS do not count).', rows: topBy(slayer, 3, -1), fmt: v => v + ' win' + (v === 1 ? '' : 's'), needGames: true },
      { icon: '🦉', title: 'Night Owl', desc: 'Most moves played between midnight and 5 AM, using a typical time zone for the player’s country. This may not match their real local time, especially in countries with several zones.', rows: topBy(owl, 3, -1), fmt: v => fmtInt(v) + ' moves', needGames: true },
      { icon: '🎉', title: 'Weekend Warrior', desc: 'Most moves played on Saturday or Sunday, using a typical time zone for the player’s country when we have one, otherwise UTC.', rows: topBy(week, 3, -1), fmt: v => fmtInt(v) + ' moves', needGames: true },
      { icon: '🏁', title: 'Last One Standing', desc: 'The player whose open game is most likely to be the last one to finish this round.', rows: topBy(last, 3, -1), fmt: v => (v * 100).toFixed(v < 0.1 ? 1 : 0) + '% chance their game is last', needPred: true },
      { icon: '🌍', title: 'Globetrotter', desc: 'Opponents from the most different countries in this tournament.', rows: topBy(globe, 3, -1), fmt: v => v + ' countr' + (v === 1 ? 'y' : 'ies') },
      { icon: '🛡️', title: 'Iron Wall', desc: 'Longest unbeaten streak (wins and ties, in order of rounds).', rows: topBy(wall, 3, -1), fmt: v => v + ' game' + (v === 1 ? '' : 's') }
    ];

    const card = t => {
      let body;
      if (t.needPred && !(M.prediction && M.prediction.games && M.prediction.games.length)) {
        body = '<p class="empty">This one appears once the next-round estimate is ready.</p>';
      } else if (!t.rows.length) {
        body = '<p class="empty">' + (t.needGames ? 'Not enough data yet — this will fill in as more games are cached.' : 'Not enough data yet.') + '</p>';
      } else {
        body = '<ol>' + t.rows.map(r => {
          const game = r.gid ? ` · ${glink(r.gid)}` : '';
          return `<li>${flag(playerCountry(r.id))} ${plink(r.id, pname(r.id))} — <span class="t-val">${esc(t.fmt(r.value, r))}</span>${game}</li>`;
        }).join('') + '</ol>';
      }
      return `<div class="trophy"><h3><span class="trophy-icon">${t.icon}</span>${esc(t.title)}</h3><p class="tdesc">${esc(t.desc)}</p>${body}</div>`;
    };

    let s = `<h2>Trophies</h2>
      <p class="muted small">Who’s in the running right now. Globetrotter and Iron Wall use every result in this tournament. The others that depend on move times, scores or ranks use the ${fmtInt(fin.length)} finished games loaded so far${totalGames ? `, out of ${fmtInt(totalGames)} in the tournament` : ''}. They update as the rest of the games are cached. Click a name to open that player’s journey, or a game number to see the board.</p>
      <div class="trophy-grid">${items.map(card).join('')}</div>`;
    el.innerHTML = s;
  }
