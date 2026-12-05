/* ===================== UI ===================== */
(function () {
  'use strict';
  if (typeof document === 'undefined') return;
  const { esc, fmtDur, fmtDate, fmtInt, rankLabel, parseResult, DAY } = OGS;
  const $ = id => document.getElementById(id);
  const S = { gen: 0, M: null, sel: null, playerTok: 0, roundSel: null, standFilter: '', standLimit: 300, holdAll: false, roundFilter: '', records: null, modalTok: 0, dashRound: null, dashMemo: null, rk: null };
  const TYPE = { s_mcmahon: 'Simultaneous McMahon', mcmahon: 'McMahon', roundrobin: 'Round Robin', s_elimination: 'Simultaneous Elimination', s_title: 'Title Tournament', swiss: 'Swiss', elimination: 'Single Elimination', double_elimination: 'Double Elimination', opengotha: 'OpenGotha' };
  const isCur = gen => gen === S.gen;
  const plink = (id, name) => `<a href="#" data-player="${Number(id)}">${esc(name)}</a>`;
  const glink = id => `<a href="https://online-go.com/game/${Number(id)}" target="_blank" rel="noopener">#${Number(id)}</a>`;
  const FLAG_SPECIAL = new Set(['un', 'eu', 'zz', 'xx', 'aa', 'a1', 'a2', 'o1', 'ap', 'an', 'su']);
  const FLAG_ALIAS = { uk: 'gb', en: 'gb', el: 'gr' };
  const FLAG_PLACEHOLDER = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="15" viewBox="0 0 20 15">' +
    '<rect width="20" height="15" rx="2" fill="#243044"/>' +
    '<circle cx="10" cy="7.5" r="5.2" fill="none" stroke="#8b9bb4" stroke-width="1"/>' +
    '<ellipse cx="10" cy="7.5" rx="2.1" ry="5.2" fill="none" stroke="#8b9bb4" stroke-width="1"/>' +
    '<path fill="none" stroke="#8b9bb4" stroke-width="1" d="M4.8 7.5h10.4M10 2.3c2 1.8 2 8.6 0 10.4M10 2.3c-2 1.8-2 8.6 0 10.4"/>' +
    '</svg>');
  function countryName(cc) {
    const raw = String(cc == null ? '' : cc).trim();
    const code = FLAG_ALIAS[raw.toLowerCase()] || raw.toLowerCase();
    if (!code || code.startsWith('_') || FLAG_SPECIAL.has(code) || !/^[a-z]{2}$/.test(code)) return 'International';
    try {
      if (typeof Intl !== 'undefined' && Intl.DisplayNames) {
        const n = new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase());
        if (n) return n;
      }
    } catch (e) {}
    return code.toUpperCase();
  }
  function flag(cc) {
    const raw = String(cc == null ? '' : cc).trim();
    if (!raw || raw === '??') return `<img class="flag" src="${FLAG_PLACEHOLDER}" width="20" height="15" alt="International" title="International">`;
    const code = FLAG_ALIAS[raw.toLowerCase()] || raw.toLowerCase();
    const special = code.startsWith('_') || FLAG_SPECIAL.has(code) || !/^[a-z]{2}$/.test(code);
    const name = special ? 'International' : countryName(code);
    if (special) return `<img class="flag" src="${FLAG_PLACEHOLDER}" width="20" height="15" alt="${esc(name)}" title="${esc(name)}">`;
    return `<img class="flag" src="https://flagcdn.com/w20/${code}.png" srcset="https://flagcdn.com/w40/${code}.png 2x" width="20" height="15" alt="${esc(name)}" title="${esc(name)}" loading="lazy">`;
  }
  function playerCountry(id) {
    const p = S.M && (S.M.playersById.get(id) || S.M.fulls.get(id));
    return p && p.country;
  }
  function searchField(id, placeholder, value) {
    const v = value || '';
    return `<div class="search-wrap${v ? ' has-value' : ''}"><input class="search-box" id="${esc(id)}" placeholder="${esc(placeholder)}" value="${esc(v)}" autocomplete="off"><button type="button" class="search-clear" data-act="clearsearch" data-for="${esc(id)}" aria-label="Clear search" title="Clear">×</button></div>`;
  }
  function syncSearchClear(input) {
    const wrap = input && input.closest && input.closest('.search-wrap');
    if (wrap) wrap.classList.toggle('has-value', !!(input.value));
  }
  function clearSearchBox(id) {
    if (id === 'standSearch') { S.standFilter = ''; S.standLimit = 300; const inp = $('standSearch'); if (inp) inp.value = ''; renderStandTable(); }
    else if (id === 'roundSearch') { S.roundFilter = ''; renderRoundDetail(); }
    const inp = $(id);
    if (inp) { syncSearchClear(inp); inp.focus(); }
  }
  function forEachMove(g, fn) {
    const moves = g && g.moves; if (!moves) return;
    const hcFree = g.handicap > 1 && (!g.initial || !g.initial.black);
    let color = g.initialPlayer === 'white' ? 'white' : 'black';
    let t = g.started || 0;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      t += Math.max(0, m[2] || 0);
      fn({ m, color, t, dur: Math.max(0, m[2] || 0), i, player: g[color] });
      if (!(hcFree && i < g.handicap - 1)) color = color === 'black' ? 'white' : 'black';
    }
  }

  const pname = id => { const M = S.M; const p = M && (M.playersById.get(id) || M.fulls.get(id)); return p ? p.username : ('#' + id); };
  const prec = span => (span > 75 * DAY ? 'month' : 'day');
  function isStoneMove(g, m) {
    const W = g.width || 19, H = g.height || 19;
    return !!(m && m[0] >= 0 && m[1] >= 0 && m[0] < W && m[1] < H);
  }
  function bothPlayedAStone(g) {
    const moves = g && g.moves; if (!moves || !moves.length) return false;
    const hcFree = g.handicap > 1 && (!g.initial || !g.initial.black);
    let color = g.initialPlayer === 'white' ? 'white' : 'black';
    let b = false, w = false;
    for (let i = 0; i < moves.length; i++) {
      if (isStoneMove(g, moves[i])) { if (color === 'black') b = true; else w = true; }
      if (b && w) return true;
      if (!(hcFree && i < g.handicap - 1)) color = color === 'black' ? 'white' : 'black';
    }
    return false;
  }
  function resignedBy(g) {
    if (!g || !g.ended) return null;
    if (!/^resignation$/i.test(g.outcome || '')) return null;
    if (g.blackLost && !g.whiteLost) return 'black';
    if (g.whiteLost && !g.blackLost) return 'white';
    return null;
  }
  function setStatus(msg, cls) { const el = $('statusLine'); el.className = cls || ''; el.textContent = msg; }
  function paintCache(st) {
    const el = $('cacheLine'); if (!el) return;
    if (!st || !st.total) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    el.classList.remove('hidden');
    const pct = Math.max(0, Math.min(100, Math.round(100 * st.have / st.total)));
    const onServer = st.source === 'server';
    if (st.done) {
      el.innerHTML = onServer
        ? `All <b>${fmtInt(st.have)}</b> games in this tournament are cached on the server. Anyone who opens this page will get them immediately.`
        : `All <b>${fmtInt(st.have)}</b> games in this tournament are cached in this browser. Reloading will be much faster.`;
    } else {
      const where = onServer
        ? `Caching games on the server: <b>${fmtInt(st.have)}</b> of ${fmtInt(st.total)} (${pct}%). This keeps going even if you leave the page.`
        : `Caching games: <b>${fmtInt(st.have)}</b> of ${fmtInt(st.total)} (${pct}%). The rest continue in the background.`;
      el.innerHTML = where + ` Trophies, highlights and the round estimate update as they arrive.<div class="cache-bar"><div style="width:${pct}%"></div></div>`;
    }
  }
  /* ---------- once-a-day refresh note ----------
     Open games, the tournament status and the player list are fetched from OGS at most once per 24 h per tournament (the cache server applies the
     rule; in browser-only mode this browser does). The note says whether this page shows cached data, how old it is and when the next refresh
     is possible, and offers a deliberate "Refresh now" (needs 1 h since the last refresh). */
  function rfSpan(ms) {
    const m = Math.max(0, Math.floor(ms / 60000)), h = Math.floor(m / 60);
    if (h >= 1) return h + 'h ' + (m % 60) + 'm';
    return m >= 1 ? m + 'm' : 'less than a minute';
  }
  function rfNow(st) { return st.serverNow + (Date.now() - st.localAt); } // the server's clock, so a wrong clock on this computer does not matter
  function rfText(st, loadStartLocal) {
    const now = rfNow(st);
    if (st.mode === 'refreshing') {
      return `Fetching open games from OGS now${st.refreshedAt != null ? ` (the previous refresh was ${rfSpan(now - st.refreshedAt)} ago)` : ''}. ${st.source === 'server' ? 'The server keeps going if you leave this page.' : ''}`;
    }
    if (st.refreshedAt == null) return '';
    const age = now - st.refreshedAt, next = st.nextAt - now;
    const thisVisit = st.refreshedAt >= loadStartLocal + (st.serverNow - st.localAt) - 2000; // refreshed by this very page load
    const head = thisVisit
      ? `Open games refreshed from OGS ${age < 60000 ? 'just now' : rfSpan(age) + ' ago'}.`
      : `<b>Cached data</b>, last refreshed ${rfSpan(age)} ago.`;
    const tail = next > 0
      ? ` Next refresh available in ${rfSpan(next)}; until then reloading this page shows the cached data and does not contact OGS for open games.`
      : ' A refresh is due: the next time this tournament is opened it asks OGS for the open games again.';
    return head + tail;
  }
  function rfPaint() {
    const el = $('refreshNote'); if (!el) return;
    const st = S.rf;
    const txt = st && S.M ? rfText(st, S.loadStart || Date.now()) : '';
    if (!txt) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    el.classList.remove('hidden');
    let btn = '';
    if (st.mode !== 'refreshing' && st.refreshedAt != null) {
      const wait = st.forceAt - rfNow(st);
      btn = wait <= 0
        ? ` <button type="button" class="secondary rf-btn" id="rfBtn" title="Ask OGS for the latest state of the open games now, instead of waiting for the daily refresh">Refresh now (asks OGS)</button>`
        : ` <span class="muted">“Refresh now” is available in ${esc(rfSpan(wait))}.</span>`;
    }
    const msg = S.rfMsg ? ` <span style="color:var(--warning);font-weight:600">${esc(S.rfMsg)}</span>` : '';
    el.innerHTML = txt + btn + msg;
    const b = $('rfBtn');
    if (b) b.onclick = async () => {
      b.disabled = true; b.textContent = 'Refreshing…';
      try { await OGS.refreshNow(S.M); S.rfMsg = ''; load(); }
      catch (e) { S.rfMsg = e && e.message ? e.message : 'Could not refresh'; if (e && e.status === 429 && st.minForceMs) st.forceAt = rfNow(st) + (e.retryAfterMs || st.minForceMs); rfPaint(); }
    };
  }
  async function rfInit(gen) {
    if (S.rfTimer) { clearInterval(S.rfTimer); S.rfTimer = null; }
    S.rfMsg = '';
    const st = await OGS.refreshState(S.M).catch(() => null);
    if (!isCur(gen)) return;
    S.rf = st; rfPaint();
    if (!st) return;
    S.rfTimer = setInterval(async () => {
      if (!isCur(gen)) { clearInterval(S.rfTimer); S.rfTimer = null; return; }
      if (S.rf && S.rf.mode === 'refreshing') { const n = await OGS.refreshState(S.M).catch(() => null); if (n && isCur(gen)) S.rf = n; }
      rfPaint();
    }, 15000);
  }

  /* While games stream in, the visuals and trophies are redrawn at most every max(1.5 s, 8x the last redraw's own cost),
     coalesced, and each piece runs in its own task so the page stays responsive. The last update of a load is immediate. */
  let heavyTimer = 0, heavyLast = 0, heavyCost = 0, heavyBusy = false, heavyAgain = 0;
  function scheduleHeavy(gen, immediate) {
    if (heavyBusy) { heavyAgain = Math.max(heavyAgain, immediate ? 2 : 1); return; }
    if (heavyTimer) { if (!immediate) return; clearTimeout(heavyTimer); }
    const wait = immediate ? 0 : Math.max(0, heavyLast + Math.max(1500, 8 * heavyCost) - Date.now());
    heavyTimer = setTimeout(async () => {
      heavyTimer = 0;
      if (!isCur(gen) || !S.M) return;
      heavyBusy = true; heavyAgain = 0;
      const t0 = performance.now(); let own = 0;
      const step = fn => { const t = performance.now(); try { fn(); } catch (e) { console.warn('Update:', e); } own += performance.now() - t; return new Promise(r => setTimeout(r, 0)); };
      try {
        if (S.M.prediction) await step(renderPrediction);
        if (isCur(gen)) await step(renderDash);
        if (isCur(gen)) await step(renderVisuals);
        if (isCur(gen)) await step(renderTrophies);
      } finally { heavyBusy = false; heavyCost = own; heavyLast = Date.now(); }
      if (heavyAgain && isCur(gen)) scheduleHeavy(gen, heavyAgain === 2);
    }, wait);
  }
  function startCacheFill(gen) {
    const M = S.M; if (!M || !isCur(gen)) return;
    // 1.5.2: annulled markers for the upset stats, from the server's cached rating histories (no OGS request); also when every game is cached here
    if (OGS.configure().statusEndpoint) OGS.pullAnnulledMarks(M).then(got => { if (got && isCur(gen)) scheduleHeavy(gen, false); });
    const inv = OGS.gameInventory(M);
    paintCache({ have: inv.have, total: inv.total, done: inv.have >= inv.total });
    if (inv.have >= inv.total) return;
    heavyLast = Date.now();
    let lastFillSig = '';
    const opts = {
      isCancelled: () => !isCur(gen),
      onPrediction: () => { if (isCur(gen)) scheduleHeavy(gen, false); },
      onFill: st => {
        if (!isCur(gen)) return;
        paintCache(st);
        const sig = st.have + '/' + st.total + '/' + !!st.done + '/' + (M.annVer || 0); // annVer: new annulled markers change the upset stats (1.5.2) // the server pushes a progress event every few seconds even when nothing changed
        if (sig === lastFillSig) return;
        lastFillSig = sig;
        scheduleHeavy(gen, !!st.done);
      }
    };
    const run = OGS.configure().statusEndpoint
      ? OGS.startServerSync(M, opts).catch(e => { if (e && e.cancelled) throw e; console.warn('Server cache sync:', e); return OGS.startFill(M, opts); })
      : OGS.startFill(M, opts);
    run.catch(e => { if (!e || !e.cancelled) console.warn('Game cache fill:', e); });
  }

  function fmtElapsed(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    if (h) return h + 'h ' + (m % 60) + 'm ' + String(s % 60).padStart(2, '0') + 's';
    if (m) return m + 'm ' + String(s % 60).padStart(2, '0') + 's';
    return s + 's';
  }
  function paintLoading() {
    if (!S.loading) return;
    const info = S.loadInfo || {};
    const st = OGS.stats();
    const completed = Math.max(0, st.done - (S.loadDone0 || 0));
    const failed = Math.max(0, st.failed - (S.loadFailed0 || 0));
    const step = info.step || 1, steps = info.steps || 6;
    const label = String(info.msg || 'starting').replace(/[.…]+$/, '');
    const phase = $('loadPhase');
    if (phase) phase.textContent = 'Step ' + step + ' of ' + steps + ': ' + label;
    const timer = $('loadTimer');
    if (timer) timer.innerHTML = 'Elapsed <b>' + esc(fmtElapsed(Date.now() - S.loadStart)) + '</b>';
    const counts = $('loadCounts');
    if (counts) counts.innerHTML = '<b>' + completed + '</b> loaded · <b>' + st.active + '</b> in progress · <b>' + st.queued + '</b> waiting'
      + (failed ? ' · <b>' + failed + '</b> failed' : '');
    const wait = st.retryIn || Math.max(0, (st.pausedUntil || 0) - Date.now());
    const th = $('loadThrottle');
    if (th) {
      if (wait > 0) { th.classList.remove('hidden'); th.textContent = 'OGS asked us to wait, trying again in ' + Math.max(1, Math.ceil(wait / 1000)) + 's'; }
      else { th.classList.add('hidden'); th.textContent = ''; }
    }
    const bar = $('progBar'), wrap = $('progWrap') || (bar && bar.parentElement);
    if (!bar || !wrap) return;
    if (info.indeterminate || info.frac == null) {
      wrap.classList.add('indet');
      bar.style.width = '35%';
    } else {
      wrap.classList.remove('indet');
      bar.style.width = Math.max(3, Math.min(99, Math.round((info.frac || 0) * 100))) + '%';
    }
  }
  function startLoading(gen) {
    S.loading = true;
    S.loadStart = Date.now();
    S.loadGen = gen;
    S.loadInfo = { step: 1, steps: 6, msg: 'starting', indeterminate: true, frac: 0 };
    const st0 = OGS.stats();
    S.loadDone0 = st0.done;
    S.loadFailed0 = st0.failed;
    const btn = $('loadBtn'), cancel = $('cancelBtn');
    if (btn) { btn.textContent = 'Loading…'; btn.disabled = true; }
    if (cancel) cancel.classList.remove('hidden');
    const panel = $('loadPanel');
    if (panel) panel.classList.remove('hidden');
    $('app').setAttribute('aria-busy', 'true');
    setStatus('');
    if (S.loadTimer) clearInterval(S.loadTimer);
    paintLoading();
    S.loadTimer = setInterval(() => { if (S.loading && isCur(gen)) paintLoading(); }, 250);
  }
  function stopLoading() {
    S.loading = false;
    if (S.loadTimer) { clearInterval(S.loadTimer); S.loadTimer = null; }
    const panel = $('loadPanel');
    if (panel) panel.classList.add('hidden');
    const btn = $('loadBtn'), cancel = $('cancelBtn');
    if (btn) { btn.textContent = 'Load'; btn.disabled = false; }
    if (cancel) cancel.classList.add('hidden');
    $('app').removeAttribute('aria-busy');
    const wrap = $('progWrap');
    if (wrap) wrap.classList.remove('indet');
  }
  function cancelLoad() {
    if (!S.loading) return;
    S.gen++;
    OGS.dropQueued(() => true);
    stopLoading();
    setStatus('Cancelled. Anything already loaded is still shown below.');
  }
  function setHash(id) {
    const want = '#' + id;
    if (location.hash === want) return;
    try { history.replaceState(null, '', want); }
    catch (e) { try { location.hash = String(id); } catch (e2) {} }
  }
  OGS.listeners.add(() => { if (S.loading) paintLoading(); });

  /* ---------- load ---------- */
  function parseId(v) {
    v = String(v || '').trim();
    const m = v.match(/tournaments?\/(\d+)/) || v.match(/^#?(\d+)$/);
    return m ? Number(m[1]) : null;
  }
  async function load() {
    const id = parseId($('tInput').value);
    if (!id) { setStatus('Enter a tournament ID (e.g. 59567) or an online-go.com/tournament/… URL.', 'error'); return; }
    const gen = ++S.gen;
    OGS.dropQueued(() => true);
    Object.assign(S, { M: null, sel: null, roundSel: null, standFilter: '', holdAll: false, roundFilter: '', records: null, standLimit: 300, dashRound: null, dashMemo: null, rk: null });
    S.playerTok++;
    S.loadingTid = id;
    setHash(id);
    renderSide();
    startLoading(gen);
    paintCache(null);
    try { await OGS.detectServer(); } catch (e) {}
    try { await OGS.cacheReady(); } catch (e) {}
    $('app').classList.remove('hidden');
    { const rkEl = $('sec-rank'); if (rkEl) { rkEl.classList.add('hidden'); rkEl.innerHTML = ''; } }
    if (S.rfTimer) { clearInterval(S.rfTimer); S.rfTimer = null; }
    S.rf = null; rfPaint();
    for (const [sec, title] of [['sec-predict', 'Next round'], ['sec-rounds', 'Rounds'], ['sec-standings', 'Standings'], ['sec-visuals', 'Highlights &amp; visuals'], ['sec-trophies', 'Trophies']])
      $(sec).innerHTML = `<h2>${title}</h2><div class="muted">Loading…</div>`;
    $('sec-player').innerHTML = '<h2>Player journey</h2><div class="muted">Pick a player in the standings (or in any table) to see their journey through this tournament.</div>';
    $('sec-overview').innerHTML = '<div class="muted">Loading tournament…</div>';
    renderMethod();
    const t0 = Date.now();
    try {
      await OGS.analyze(id, {
        isCancelled: () => !isCur(gen),
        onProgress: (msg, info) => {
          if (!isCur(gen) || !S.loading) return;
          if (info) S.loadInfo = info;
          else S.loadInfo = Object.assign({}, S.loadInfo, { msg: msg, indeterminate: !S.loadInfo || S.loadInfo.frac == null });
          paintLoading();
        },
        onUpdate: (stage, M) => {
          if (!isCur(gen)) return;
          S.M = M;
          if (stage === 'tournament') { renderOverview(); sideVisit(M); }
          if (stage === 'rounds') { S.records = buildRecords(M); renderOverview(); }
          if (stage === 'roundinfo') renderRounds();
          if (stage === 'players') { renderStandings(); renderRounds(); renderDash(); renderVisuals(); renderTrophies(); renderOverview(); if (S.sel) renderPlayer(S.sel); }
          if (stage === 'prediction') { renderPrediction(); renderRounds(); renderDash(); renderVisuals(); renderTrophies(); }
          if (stage === 'done') { renderOverview(); renderDash(); renderVisuals(); renderTrophies(); rkInit(gen); rfInit(gen); }
        }
      });
      if (isCur(gen)) {
        stopLoading();
        const st = OGS.stats();
        let doneMsg = `Loaded in ${fmtElapsed(Date.now() - t0)} · ${st.done} request${st.done === 1 ? '' : 's'} this session`;
        if (st.throttled) doneMsg += `. OGS asked us to slow down ${st.throttled} time${st.throttled === 1 ? '' : 's'}; we waited and tried again`;
        if (S.M.errors.length) doneMsg += `. ${S.M.errors.length} item${S.M.errors.length === 1 ? '' : 's'} failed to load`;
        setStatus(doneMsg);
        startCacheFill(gen);
      }
    } catch (e) {
      if (e && e.cancelled) return;
      if (isCur(gen)) {
        stopLoading();
        const msg = e && e.status === 404 ? 'Tournament not found. Check the ID.' : ('Could not load: ' + (e && e.message ? e.message : e));
        setStatus(msg, 'error');
        if (!S.M || !S.M.t) $('sec-overview').innerHTML = `<div class="error">${esc(msg)}</div>`;
      }
    }
  }

  /* ---------- per-player records from round tables ---------- */
  function buildRecords(M) {
    const rec = new Map();
    const get = id => { let r = rec.get(id); if (!r) { r = { id, w: 0, l: 0, t: 0, o: 0, byRound: new Map(), cum: [] }; rec.set(id, r); } return r; };
    for (const r of M.rounds) {
      for (const [b, w, res, gid] of r.m) {
        const p = parseResult(res);
        const add = (me, opp, color) => {
          const R = get(me); let o;
          if (!p) { o = 'o'; R.o++; } else if (p === 'T') { o = 't'; R.t++; } else if ((p === 'B') === (color === 'black')) { o = 'w'; R.w++; } else { o = 'l'; R.l++; }
          if (!R.byRound.has(r.n)) R.byRound.set(r.n, []);
          R.byRound.get(r.n).push({ opp, color, res: o, gid });
        };
        add(b, w, 'black'); add(w, b, 'white');
      }
      for (const by of r.byes) { const R = get(by); if (!R.byRound.has(r.n)) R.byRound.set(r.n, []); R.byRound.get(r.n).push({ bye: true }); }
    }
    for (const R of rec.values()) {
      let c = 0;
      R.cum = M.rounds.map(r => { const g = R.byRound.get(r.n) || []; c += g.filter(x => x.res === 'w').length + 0.5 * g.filter(x => x.res === 't').length; return c; });
    }
    return rec;
  }
  function standingsSorted(M) {
    const a = (M.players || []).slice();
    a.sort((x, y) => ((x.trank || 1e9) - (y.trank || 1e9)) || ((y.points ?? 0) - (x.points ?? 0)) || ((y.sos ?? 0) - (x.sos ?? 0)) || ((y.sodos ?? 0) - (x.sodos ?? 0)) || ((y.ranking || 0) - (x.ranking || 0)) || String(x.username).localeCompare(String(y.username)));
    return a;
  }

  /* ---------- overview ---------- */
  function tcText(tc) {
    if (!tc) return '—';
    const d = s => fmtDur((s || 0) * 1000);
    switch (tc.system || tc.time_control) {
      case 'fischer': return `Fischer: ${d(tc.initial_time)} + ${d(tc.time_increment)}/move, max ${d(tc.max_time)}`;
      case 'byoyomi': return `Byo-yomi: ${d(tc.main_time)} + ${tc.periods}×${d(tc.period_time)}`;
      case 'canadian': return `Canadian: ${d(tc.main_time)} + ${d(tc.period_time)}/${tc.stones_per_period} stones`;
      case 'simple': return `Simple: ${d(tc.per_move)}/move`;
      case 'absolute': return `Absolute: ${d(tc.total_time)}`;
      case 'none': return 'No time limit';
      default: return String(tc.system || tc.time_control || '—');
    }
  }
  function renderOverview() {
    const M = S.M; if (!M || !M.t) return;
    const t = M.t;
    const nR = t.type === 'roundrobin' ? 1 : t.settings.num_rounds;
    const curMeta = M.rounds && M.rounds.find(r => r.n === M.currentRound);
    let curTxt = '';
    if (curMeta) { const fin = curMeta.m.filter(m => parseResult(m[2])).length; curTxt = `${fmtInt(fin)} / ${fmtInt(curMeta.m.length)} games done`; }
    const status = t.ended ? `<span class="badge b-mut">Finished ${esc(fmtDate(t.ended))}</span>` : t.started ? '<span class="badge b-ok">In progress</span>' : '<span class="badge b-res">Not started</span>';
    const tiles = [
      ['Type', esc(TYPE[t.type] || t.type)],
      ['Time control', esc(tcText(t.tcp)), [t.tcp.pause_on_weekends ? 'clocks pause on weekends' : 'no weekend pause', t.disableVacation ? 'vacation disabled' : 'vacation allowed'].map(esc).join(' · ')],
      ['Started', esc(fmtDate(t.started)), t.started ? esc(fmtDur((t.ended || M.now) - t.started) + (t.ended ? ' total' : ' ago')) : ''],
      ['Round', t.ended ? esc(`${M.rounds ? M.rounds.length : '?'} rounds played`) : esc(`${M.currentRound ?? '?'} of ${nR ?? '?'}`), t.ended ? '' : esc(curTxt)],
      ['Players', M.players ? fmtInt(M.players.length) : '…', M.players ? esc(`${M.players.filter(p => p.dq).length} disqualified · ${M.players.filter(p => p.resigned).length} withdrew`) : ''],
      ['Games', M.rounds ? fmtInt(M.rounds.reduce((s, r) => s + r.m.length, 0)) : '…', M.rounds ? esc(`${fmtInt(M.rounds.reduce((s, r) => s + r.m.filter(m => !parseResult(m[2])).length, 0))} still open`) : ''],
      ['Board / rules', esc(`${t.board}×${t.board} · ${t.rules} · handicap ${t.handicap}`), esc(t.ranked ? 'ranked' : 'unranked')],
    ];
    const desc = t.description ? `<details style="margin-top:12px"><summary>Tournament description</summary><div class="muted small" style="white-space:pre-wrap;margin-top:6px">${esc(t.description)}</div></details>` : '';
    $('sec-overview').innerHTML = `
      <h2 style="margin-bottom:4px">${esc(t.name)} ${status} ${favButton(t.id)}</h2>
      <div class="muted small" style="margin-bottom:14px">Tournament <a href="https://online-go.com/tournament/${Number(t.id)}" target="_blank" rel="noopener">#${Number(t.id)} on OGS ↗</a>
        ${t.director ? ` · Director ${esc(t.director.username)}` : ''}${t.group ? ` · Group ${esc(t.group.name)}` : ''}</div>
      <div class="stats-grid">${tiles.map(([l, v, s]) => `<div class="stat"><div class="stat-label">${esc(l)}</div><div class="stat-value" style="font-size:1.05rem">${v}</div>${s ? `<div class="stat-sub">${s}</div>` : ''}</div>`).join('')}</div>${desc}`;
  }
