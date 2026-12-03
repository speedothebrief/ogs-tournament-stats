  /* ---------- rank history: field rank distribution over time and a per-player rank plot ----------
     Data: each player's rating history, collected by the cache server (OGS gives it as a text file that browsers may not fetch
     directly, so this card needs the server). All maths lives in the engine (OGS.rankDistribution, OGS.rankColumns,
     OGS.rankSummary); this file only draws. Histories are typed arrays; canvases are drawn from per-pixel-column summaries and
     redraws are coalesced and memoised, so a 2,000-player field costs a few ms per redraw. Purely descriptive: nothing is scored. */
  const RK_RANGES = [['1 month', 1], ['3 months', 3], ['6 months', 6], ['1 year', 12], ['All time', 0]];
  const RK_PLOT_RANGES = [['Tournament + window before', 't'], ['1 year before → end', '1y'], ['All time', 'all']];
  const RK_C = { bg: '#141c28', grid: '#2d3a4d', text: '#8b9bb4', accent: '#58a6ff', amber: '#d29922', green: '#3fb950', red: '#f85149', violet: '#bc8cff', white: '#e6edf3' };
  const rkNew = () => ({ gen: S.gen, status: null, pulling: false, polling: false, range: 3, selT: null, player: null, plotRange: 't', params: Object.assign({}, OGS.RK_DEFAULTS), refT: null,
    tFilter: '', sort: 'rank', sortDir: -1, limit: 100, built: false, distMemo: null, tblMemo: null, histVer: -1, timer: 0, lastCols: null });
  const rkOK = () => S.rk && S.rk.gen === S.gen;
  const rkDay = OGS.DAY;
  function rkRef(M) { return S.rk.refT || (M.t && (M.t.timeStart || M.t.started)) || null; }
  function rkBars(M) {
    const st = (M.t && M.t.settings) || {}, lo = Number(st.lower_bar), up = Number(st.upper_bar);
    return Number.isFinite(lo) && Number.isFinite(up) && st.lower_bar !== '' && st.upper_bar !== '' && (M.t.type === 'mcmahon' || M.t.type === 's_mcmahon') ? { lower: lo, upper: up } : null;
  }
  const rkEnd = M => Math.min(M.now || Date.now(), (M.t && M.t.ended) || M.now || Date.now());
  const rkLbl = k => k == null ? '—' : OGS.rankTenths(k); // OGS's own 'with tenths' form, e.g. 11.1k / 2.4d
  const rkRate = k => Math.round(OGS.rankToRating(k)).toLocaleString('en-US');
  const rkBarLabel = (lab, k) => `${lab} ${rankLabel(k)} · rating ${rkRate(k)}`;
  const rkDate = ms => fmtDate(ms, 'day');
  const rkHists = M => (M.hist ? [...M.hist.values()] : []);

  function rkCanvas(id, h) {
    const c = $(id); if (!c) return null;
    const dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.max(300, c.parentElement.clientWidth);
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.width = w + 'px'; c.style.height = h + 'px'; }
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); g.font = '11px -apple-system, Segoe UI, Roboto, sans-serif';
    return { c, g, w, h };
  }
  function rkTicksX(g, t0, t1, X, y, l, r) { // date labels along the bottom
    const n = Math.max(2, Math.min(7, Math.floor((r - l) / 110)));
    g.fillStyle = RK_C.text; g.strokeStyle = RK_C.grid; g.lineWidth = 1;
    for (let i = 0; i <= n; i++) { const t = t0 + (t1 - t0) * i / n, x = X(t); g.textAlign = i === 0 ? 'left' : i === n ? 'right' : 'center'; g.fillText(fmtDate(t, (t1 - t0) < 200 * rkDay ? 'day' : 'month'), x, y); }
  }

  /* ---------- status / loading ---------- */
  function rkFmtEta(sec) { return sec < 90 ? Math.max(1, Math.round(sec)) + ' s' : sec < 5400 ? Math.round(sec / 60) + ' min' : (sec / 3600).toFixed(1) + ' h'; }
  function rkRenderStatus() {
    const M = S.M, el = $('rkStatus'); if (!el || !M) return;
    const st = S.rk.status, have = M.hist ? M.hist.size : 0;
    let h = '';
    if (!OGS.ratingUrls(M.tid)) {
      h = `<div class="assume"><b>Needs the cache server.</b> OGS publishes rating histories only as a text file that browsers are not allowed to fetch directly, so this card works when the page is served by the cache server (Docker image / <code>server/</code>). Opened as a plain file, it cannot show rank history. Everything else on the page works as before.</div>`;
    } else if (!st) {
      h = '<div class="muted">Checking the server…</div>';
    } else {
      const total = st.total || (M.players ? M.players.length : 0), todo = Math.max(0, total - st.have);
      const eta = todo / 1.6; // the server's polite rate is ~1.6 requests/s, shared with any game crawl running at the same time
      if (st.state === 'running') h = `<div class="small">The server is collecting rating histories: <b>${fmtInt(st.have)}</b> of <b>${fmtInt(total)}</b> players${st.failed ? ` (${fmtInt(st.failed)} failed so far, retried at the end)` : ''}. About ${rkFmtEta(eta)} left at the server's polite request rate. It keeps going if you close this page.</div><div class="progress" style="margin-top:8px"><div style="width:${total ? (st.have / total * 100).toFixed(1) : 0}%"></div></div>`;
      else if (st.state === 'done' && st.have >= total && total) h = `<div class="small muted">Rating histories for all <b>${fmtInt(total)}</b> players are cached on the server${have && have < total ? ` · loaded into this page: ${fmtInt(have)}` : ''}.</div>`;
      else if (st.state === 'error') h = `<div class="error small">The rating-history crawl stopped: ${esc(st.error || 'unknown error')}.</div><button type="button" data-rkact="start">Try again</button>`;
      else h = `<div class="small">${st.have ? `<b>${fmtInt(st.have)}</b> of <b>${fmtInt(total)}</b> players' histories are cached.` : 'No rating histories are cached for this tournament yet.'}${st.state === 'partial' && st.failed ? ` ${fmtInt(st.failed)} could not be fetched.` : ''}
        Collecting ${st.have ? 'the rest' : 'them'} takes about <b>${rkFmtEta(eta)}</b> at the server's polite request rate (one small request per player, ~1.6 per second) and uses a few tens of MB of disk. It runs on the server, so you can close the page.</div>
        <div style="margin-top:8px"><button type="button" data-rkact="start">${st.have ? 'Collect the rest' : 'Collect rating histories'}</button></div>`;
    }
    el.innerHTML = h;
  }
  async function rkRefreshStatus() {
    const M = S.M; if (!M || !rkOK() || !OGS.ratingUrls(M.tid)) return null;
    const st = await OGS.ratingStatus(M.tid); if (!rkOK() || S.M !== M) return null;
    if (st) S.rk.status = st;
    rkRenderStatus();
    return st;
  }
  async function rkPull() {
    const M = S.M, rk = S.rk; if (!M || !rkOK() || rk.pulling) return;
    rk.pulling = true; const gen = S.gen;
    try { await OGS.pullRatings(M, { isCancelled: () => !isCur(gen), onBatch: () => rkSchedule() }); } catch (e) { /* the next poll tries again */ }
    rk.pulling = false; if (isCur(gen)) rkSchedule();
  }
  async function rkPoll(gen) { // while the server is collecting: pull what is there, then check again in a few seconds
    const rk = S.rk; if (!rk || rk.polling) return; rk.polling = true;
    try {
      for (let i = 0; i < 2000 && isCur(gen) && rkOK(); i++) {
        const st = await rkRefreshStatus(); if (!st) break;
        if (st.have > (S.M.hist ? S.M.hist.size : 0)) await rkPull();
        if (st.state !== 'running') break;
        await new Promise(r => setTimeout(r, 4000));
      }
    } finally { rk.polling = false; }
  }
  async function rkInit(gen) { // called once a tournament has loaded
    const M = S.M; if (!M || !isCur(gen)) return;
    if (!S.rk || S.rk.gen !== gen) S.rk = rkNew();
    rkBuild();
    if (!OGS.ratingUrls(M.tid)) { rkRenderStatus(); return; }
    const st = await rkRefreshStatus(); if (!st || !isCur(gen)) return;
    if (st.have > 0) await rkPull();
    if (st.state === 'running') rkPoll(gen);
  }
  async function rkStart() {
    const M = S.M; if (!M) return; const gen = S.gen;
    const st = await OGS.ratingStatus(M.tid, { start: true });
    if (st && isCur(gen)) { S.rk.status = st; rkRenderStatus(); rkPoll(gen); }
  }

  /* ---------- skeleton (built once per tournament; inputs inside it keep their focus while the parts below redraw) ---------- */
  function rkBuild() {
    const M = S.M, el = $('sec-rank'); if (!M || !el) return;
    if (S.rk.built && S.rk.builtFor === M.tid) return;
    S.rk.built = true; S.rk.builtFor = M.tid;
    const P = S.rk.params;
    el.classList.remove('hidden');
    el.innerHTML = `<h2>Rank history</h2>
      <div id="rkStatus"></div>
      <div id="rkBody" class="hidden">
        <div class="note small">Rank is computed from each player's rating after every game with OGS's own formula: <b>rank = ln(rating ÷ 525) × 23.15</b>, and back, <b>rating = 525 × e<sup>rank ÷ 23.15</sup></b> (rank 0 = 30k, 29 = 1k, 30 = 1d, 38 = 9d). OGS's API reports this rank limited to 25k–9d (5 to 38); the plots here use the unclamped value, so players below 25k or above 9d show where they really are. Checked against the rank OGS reports: 2,230 players of this tournament and 54 other accounts (ratings 434 to 2802): the same to 1e-9 ranks once the 25k–9d limit is applied; the rating → rank → rating round trip is exact to 1e-15 between ratings 100 and 6000. Fractions are written the way OGS writes them (11.1k, 2.4d). The right-hand axes show the rating that goes with each rank. Ratings move for many ordinary reasons — breaks, a new account settling in, changes in strength, shifts of the whole rating pool — so read these as descriptions, not explanations.</div>
        <h3 style="margin-top:14px">Rank distribution of the field over time</h3>
        <div class="muted small">How many of the tournament's players had each rank on each date, from a window before the start through the tournament. Click or drag on the chart, use the slider, or the date buttons.</div>
        <div id="rkRangeChips" class="round-chips" style="margin:8px 0"></div>
        <div id="rkDateChips" class="round-chips" style="margin:0 0 8px"></div>
        <div class="rk-wrap"><canvas id="rkHeat" role="img" aria-label="Rank distribution of the field over time"></canvas></div>
        <input type="range" id="rkSlider" min="0" max="100" value="0" style="width:100%" aria-label="Selected date">
        <div class="legend small" style="margin:2px 0 6px"><span><i style="background:${RK_C.accent}"></i>players (brighter = more)</span><span><i style="background:${RK_C.amber}"></i>median rank</span><span><i style="background:${RK_C.white}"></i>10th–90th percentile</span><span><i style="background:${RK_C.green}"></i>tournament start</span><span><i style="background:${RK_C.violet}"></i>McMahon bars</span></div>
        <div id="rkHist"></div>
        <h3>One player's rank over time</h3>
        <div class="rk-bar"><div class="search-wrap" style="flex:1;min-width:220px;margin:0"><input class="search-box" id="rkSearch" placeholder="Search a player in this tournament…" autocomplete="off"></div><div id="rkPlotRange" class="round-chips"></div></div>
        <div id="rkSug" class="rk-sug"></div>
        <div id="rkPlotHead" class="small" style="margin:6px 0"></div>
        <div class="rk-wrap" id="rkPlotWrap"><canvas id="rkPlot" role="img" aria-label="Rank of the selected player over time"></canvas><div id="rkTip" class="rk-tip hidden"></div></div>
        <div class="legend small" style="margin:2px 0 6px"><span><i style="background:${RK_C.accent}"></i>rank (band = ± rating deviation)</span><span><i style="background:${RK_C.red}"></i>lost game</span><span><i style="background:${RK_C.green}"></i>tournament start</span><span><i style="background:#8b9bb4"></i>round starts</span><span><i style="background:${RK_C.amber}"></i>window before the start</span></div>
        <h3>Ranks around the start</h3>
        <div id="rkExplain" class="muted small"></div>
        <div class="rk-params"><label class="rk-f" title="How many days before the reference date to compare with">Days before start <input type="number" data-rkp-param="windowDays" value="${P.windowDays}" step="1" min="1"></label>
          <label class="rk-f" title="Defaults to the tournament's scheduled start. OGS does not publish when each player registered, so type a different date if you know one">Reference date <input type="date" id="rkRefDate"></label><button type="button" class="secondary" data-rkact="reset">Reset</button></div>
        <div id="rkSummary" class="small" style="margin:8px 0"></div>
        <div class="rk-bar"><div class="search-wrap" style="flex:1;min-width:200px;margin:0"><input class="search-box" id="rkFilter" placeholder="Filter the table by name…" autocomplete="off"></div></div>
        <div id="rkTable" class="scroll" style="margin-top:8px"></div>
        <div id="rkDrill"></div>
      </div>`;
    const ri = $('rkRefDate'); const r0 = rkRef(M); if (ri && r0) ri.value = new Date(r0).toISOString().slice(0, 10);
    rkBindEvents();
  }

  function rkBindEvents() {
    const el = $('sec-rank');
    if (!el._rkBound) { el._rkBound = true; rkBindCard(el); }
    rkBindCanvases();
    if (!window._rkResize) { window._rkResize = true; window.addEventListener('resize', () => { const rk = S.rk; if (!rk) return; clearTimeout(rk.rz); rk.rz = setTimeout(() => { if (rkOK() && S.M && S.M.hist && S.M.hist.size) { rkRenderDist(); rkRenderPlot(); } }, 150); }); }
  }
  function rkBindCard(el) {
    el.addEventListener('click', e => {
      const a = e.target.closest('[data-rkact],[data-rkrange],[data-rkdate],[data-rkprange],[data-rkp],[data-rksort],[data-rkmore]'); if (!a) return;
      if (a.dataset.rkact === 'start') { rkStart(); return; }
      if (a.dataset.rkact === 'reset') { S.rk.params = Object.assign({}, OGS.SB_DEFAULTS); S.rk.refT = null; el.querySelectorAll('[data-rkp-param]').forEach(i => { i.value = S.rk.params[i.dataset.rkpParam]; }); const r0 = rkRef(S.M); if (r0) $('rkRefDate').value = new Date(r0).toISOString().slice(0, 10); S.rk.selT = null; rkRender(true); return; }
      if (a.hasAttribute('data-rkrange')) { S.rk.range = Number(a.dataset.rkrange); S.rk.distMemo = null; rkRender(); return; }
      if (a.hasAttribute('data-rkdate')) { S.rk.selT = Number(a.dataset.rkdate); rkRenderDist(); return; }
      if (a.hasAttribute('data-rkprange')) { S.rk.plotRange = a.dataset.rkprange; rkRenderPlot(); return; }
      if (a.hasAttribute('data-rksort')) { const k = a.dataset.rksort; if (S.rk.sort === k) S.rk.sortDir = -S.rk.sortDir; else { S.rk.sort = k; S.rk.sortDir = -1; } rkRenderTable(); return; }
      if (a.hasAttribute('data-rkmore')) { S.rk.limit += 200; rkRenderTable(); return; }
      if (a.hasAttribute('data-rkp')) { e.preventDefault(); rkSelect(Number(a.dataset.rkp), true); }
    });
    el.addEventListener('change', e => {
      const t = e.target;
      if (t.dataset && t.dataset.rkpParam) { const v = Number(t.value); if (Number.isFinite(v) && v >= 1) { S.rk.params[t.dataset.rkpParam] = v; S.rk.tblMemo = null; S.rk.distMemo = null; rkRender(); } }
      else if (t.id === 'rkRefDate') { const ms = Date.parse(t.value + 'T00:00:00Z'); S.rk.refT = Number.isFinite(ms) ? ms : null; S.rk.tblMemo = null; S.rk.distMemo = null; S.rk.selT = null; rkRender(); }
    });
    el.addEventListener('input', e => {
      const t = e.target;
      if (t.id === 'rkSlider') { const d = S.rk.distMemo; if (d) { S.rk.selT = d.times[Number(t.value)] * 1000; rkRenderDist(true); } }
      else if (t.id === 'rkSearch') { syncSearchClear(t); rkSuggest(t.value); }
      else if (t.id === 'rkFilter') { S.rk.tFilter = t.value.trim().toLowerCase(); S.rk.limit = 100; rkRenderTable(); }
    });
  }
  function rkBindCanvases() {
    const heat = $('rkHeat'); let drag = false;
    const pickT = ev => { const d = S.rk.distMemo, L = S.rk.lastCols; if (!d || !L) return; const r = heat.getBoundingClientRect(); const f = Math.min(1, Math.max(0, (ev.clientX - r.left - L.l) / (L.w - L.l - L.r))); S.rk.selT = d.times[Math.min(d.nt - 1, Math.round(f * (d.nt - 1)))] * 1000; rkRenderDist(true); };
    heat.addEventListener('pointerdown', ev => { drag = true; heat.setPointerCapture(ev.pointerId); pickT(ev); });
    heat.addEventListener('pointermove', ev => { if (drag) pickT(ev); });
    heat.addEventListener('pointerup', () => { drag = false; });
    const plot = $('rkPlot');
    plot.addEventListener('pointermove', ev => rkTip(ev));
    plot.addEventListener('pointerleave', () => { $('rkTip').classList.add('hidden'); });
  }

  /* ---------- redraw scheduling ---------- */
  function rkSchedule() {
    const rk = S.rk; if (!rk || rk.timer) return;
    rk.timer = setTimeout(() => { rk.timer = 0; if (rkOK()) rkRender(); }, 350);
  }
  function rkRender(force) {
    const M = S.M, rk = S.rk; if (!M || !rk || !rk.built) return;
    rkRenderStatus();
    const n = M.hist ? M.hist.size : 0;
    $('rkBody').classList.toggle('hidden', !n);
    if (!n) return;
    if (force || rk.histVer !== M.histVer) { rk.histVer = M.histVer; rk.distMemo = null; rk.tblMemo = null; }
    rkRenderDist(); rkRenderPlot(); rkRenderTable();
  }

  /* ---------- 1. field distribution over time ---------- */
  function rkKeyDates(M) {
    const ref = rkRef(M), end = rkEnd(M), out = [];
    if (ref) { out.push(['Start', ref]); out.push([S.rk.params.windowDays + ' days before', ref - S.rk.params.windowDays * rkDay]); }
    for (const ri of M.roundInfo || []) if (ri.start && ref && Math.abs(ri.start - ref) > rkDay && ri.start <= end) out.push(['Round ' + ri.n, ri.start]);
    out.push([M.t && M.t.ended ? 'Tournament end' : 'Today', end]);
    return out.sort((a, b) => a[1] - b[1]);
  }
  function rkDist(M) {
    const rk = S.rk, ref = rkRef(M) || (M.now || Date.now()), hs = rkHists(M);
    const end = Math.max(rkEnd(M), ref + 7 * rkDay); // through the tournament (or today while it runs)
    let t0;
    if (rk.range) t0 = ref - rk.range * 30.44 * rkDay; else { t0 = Infinity; for (const H of hs) if (H.n && H.t[0] * 1000 < t0) t0 = H.t[0] * 1000; if (!Number.isFinite(t0)) t0 = ref - 365 * rkDay; }
    const wpx = Math.max(300, ($('rkHeat').parentElement.clientWidth || 800) - 60), nt = Math.max(40, Math.min(240, Math.floor(wpx / 4)));
    const key = [rk.range, ref, M.histVer, nt, end].join('|');
    if (rk.distMemo && rk.distMemo.key === key) return rk.distMemo;
    const times = new Float64Array(nt); for (let i = 0; i < nt; i++) times[i] = Math.round((t0 + (end - t0) * i / (nt - 1)) / 1000);
    const d = OGS.rankDistribution(hs, times, 42); d.key = key; d.t0 = t0; d.t1 = end;
    let lo = 41, hi = 0, mx = 1;
    for (let ti = 0; ti < nt; ti++) for (let b = 0; b < 42; b++) { const c = d.counts[ti * 42 + b]; if (c) { if (b < lo) lo = b; if (b > hi) hi = b; if (c > mx) mx = c; } }
    d.bLo = Math.max(0, Math.min(lo, hi) - 0); d.bHi = Math.min(41, Math.max(hi, lo + 4)); d.mx = mx;
    rk.distMemo = d; return d;
  }
  function rkHeatColor(f) { // 0..1 → dark blue → accent → near white
    const a = [20, 28, 40], b = [88, 166, 255], c = [230, 240, 255]; const mix = (p, q, t) => p.map((v, i) => Math.round(v + (q[i] - v) * t));
    const x = f < 0.6 ? mix(a, b, f / 0.6) : mix(b, c, (f - 0.6) / 0.4); return `rgb(${x[0]},${x[1]},${x[2]})`;
  }
  function rkRenderDist(light) {
    const M = S.M, rk = S.rk; if (!M || !M.hist || !M.hist.size) return;
    const d = rkDist(M), ref = rkRef(M);
    if (rk.selT == null || rk.selT < d.t0 || rk.selT > d.t1) rk.selT = ref && ref >= d.t0 && ref <= d.t1 ? ref : d.t1;
    const sel = rk.selT, bars = rkBars(M);
    if (!light) {
      $('rkRangeChips').innerHTML = '<span class="muted small" style="align-self:center">Show from before the start:</span>' + RK_RANGES.map(([l, m]) => `<span class="round-chip${rk.range === m ? ' active' : ''}" data-rkrange="${m}">${l}</span>`).join('');
      $('rkDateChips').innerHTML = '<span class="muted small" style="align-self:center">Jump to:</span>' + rkKeyDates(M).map(([l, t]) => `<span class="round-chip" data-rkdate="${t}" title="${esc(rkDate(t))}">${esc(l)}</span>`).join('');
    }
    const sl = $('rkSlider'); sl.max = d.nt - 1; sl.value = Math.round((sel - d.t0) / (d.t1 - d.t0) * (d.nt - 1));
    const cv = rkCanvas('rkHeat', 290); if (!cv) return;
    const { g, w, h } = cv, l = 44, r = 48, t = 8, b = 22, nb = d.bHi - d.bLo + 1, ph = h - t - b, pw = w - l - r;
    rk.lastCols = { w, l, r };
    const X = ms => l + (ms - d.t0) / (d.t1 - d.t0) * pw, rowH = ph / nb, Y = bin => t + (d.bHi - bin) * rowH; // top edge of a bin
    const colW = pw / d.nt;
    for (let ti = 0; ti < d.nt; ti++) {
      for (let bi = d.bLo; bi <= d.bHi; bi++) {
        const c = d.counts[ti * 42 + bi]; if (!c) continue;
        g.fillStyle = rkHeatColor(Math.sqrt(c / d.mx)); g.fillRect(l + ti * colW, Y(bi), colW + 0.6, rowH + 0.6);
      }
    }
    g.strokeStyle = RK_C.grid; g.fillStyle = RK_C.text; g.lineWidth = 1; g.textAlign = 'right';
    const step = Math.max(1, Math.ceil(nb / 9));
    for (let bi = d.bLo; bi <= d.bHi; bi++) if ((bi - d.bLo) % step === 0) { const y = Y(bi) + rowH / 2; g.textAlign = 'right'; g.fillText(rankLabel(bi), l - 5, y + 4); g.textAlign = 'left'; g.fillText('≈' + rkRate(bi + 0.5), w - r + 4, y + 4); g.textAlign = 'right'; g.beginPath(); g.moveTo(l - 2, y); g.lineTo(l, y); g.stroke(); }
    const line = (arr, color, wd, dash) => { g.beginPath(); g.strokeStyle = color; g.lineWidth = wd; g.setLineDash(dash || []); let on = false; for (let ti = 0; ti < d.nt; ti++) { if (!d.n[ti]) { on = false; continue; } const x = l + (ti + 0.5) * colW, y = t + (d.bHi + 1 - arr[ti]) * rowH; if (on) g.lineTo(x, y); else { g.moveTo(x, y); on = true; } } g.stroke(); g.setLineDash([]); };
    line(d.q10, 'rgba(230,237,243,.55)', 1, [3, 3]); line(d.q90, 'rgba(230,237,243,.55)', 1, [3, 3]); line(d.med, RK_C.amber, 2);
    if (bars) for (const [k, lab] of [[bars.lower, 'lower bar'], [bars.upper, 'upper bar']]) { if (k < d.bLo || k > d.bHi + 1) continue; const y = t + (d.bHi + 1 - k) * rowH; g.strokeStyle = RK_C.violet; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(l, y); g.lineTo(w - r, y); g.stroke(); g.setLineDash([]); g.fillStyle = RK_C.violet; g.textAlign = 'left'; g.fillText(rkBarLabel(lab, k), l + 4, y - 3); }
    const vline = (ms, color, dash, label) => { if (ms < d.t0 || ms > d.t1) return; const x = X(ms); g.strokeStyle = color; g.lineWidth = 1.5; g.setLineDash(dash); g.beginPath(); g.moveTo(x, t); g.lineTo(x, h - b); g.stroke(); g.setLineDash([]); if (label) { g.fillStyle = color; g.textAlign = x > w - 90 ? 'right' : 'left'; g.fillText(label, x + (x > w - 90 ? -4 : 4), t + 11); } };
    for (const ri of M.roundInfo || []) if (ri.start) vline(ri.start, 'rgba(139,155,180,.7)', [2, 3], 'R' + ri.n);
    if (ref) vline(ref, RK_C.green, [], 'start');
    vline(sel, RK_C.white, [], null);
    rkTicksX(g, d.t0, d.t1, X, h - 6, l, w - r);
    // the histogram for the selected date, with the reference date outlined for comparison
    const times = [Math.round(sel / 1000)]; if (ref) times.push(Math.round(ref / 1000));
    const dd = OGS.rankDistribution(rkHists(M), times, 42);
    const bw = 22, bh = 120, pad = 6, lo = d.bLo, hi = d.bHi, nbins = hi - lo + 1, W = 900, cw = (W - 10) / nbins; let mxc = 1; for (let bi = lo; bi <= hi; bi++) { mxc = Math.max(mxc, dd.counts[bi], ref ? dd.counts[42 + bi] : 0); }
    let s = `<svg viewBox="0 0 ${W} ${bh + 34}" width="100%" role="img" aria-label="Rank histogram at the selected date">`;
    for (let bi = lo; bi <= hi; bi++) {
      const x = 5 + (bi - lo) * cw, c = dd.counts[bi], hh = c / mxc * bh;
      s += `<rect x="${(x + 1).toFixed(1)}" y="${(bh + 4 - hh).toFixed(1)}" width="${(cw - 2).toFixed(1)}" height="${hh.toFixed(1)}" fill="${RK_C.accent}" opacity=".85"><title>${esc(rankLabel(bi))}: ${c} players on ${esc(rkDate(sel))}</title></rect>`;
      if (ref) { const c2 = dd.counts[42 + bi], h2 = c2 / mxc * bh; s += `<rect x="${(x + 1).toFixed(1)}" y="${(bh + 4 - h2).toFixed(1)}" width="${(cw - 2).toFixed(1)}" height="${h2.toFixed(1)}" fill="none" stroke="${RK_C.amber}" stroke-width="1.5"><title>${esc(rankLabel(bi))}: ${c2} players on the reference date</title></rect>`; }
      if ((bi - lo) % Math.max(1, Math.ceil(nbins / 20)) === 0) s += `<text x="${(x + cw / 2).toFixed(1)}" y="${bh + 18}" text-anchor="middle" style="font-size:10px">${esc(rankLabel(bi))}</text>`;
    }
    s += '</svg>';
    const n1 = dd.n[0], med = n1 ? dd.med[0] : null;
    const note = `<div class="small" style="margin-top:2px"><b>${esc(rkDate(sel))}</b>: ${fmtInt(n1)} of ${fmtInt(M.hist.size)} players rated · median ${esc(rkLbl(med))} · middle 80% from ${esc(rankLabel(dd.q10[0]))} to ${esc(rankLabel(dd.q90[0]))}${ref && sel !== ref ? ` · <span style="color:${RK_C.amber}">outline = the reference date (${esc(rkDate(ref))}): ${fmtInt(dd.n[1])} players, median ${esc(rkLbl(dd.med[1]))}</span>` : ''}</div>`;
    $('rkHist').innerHTML = s + note;
  }

  /* ---------- 2. one player's rank over time ---------- */
  function rkSuggest(q) {
    const M = S.M, box = $('rkSug'); q = (q || '').trim().toLowerCase();
    if (!q || !M.players) { box.innerHTML = ''; return; }
    const hits = [];
    for (const p of M.players) { const u = String(p.username).toLowerCase(); const i = u.indexOf(q); if (i >= 0) hits.push([i, u.length, p]); }
    hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    box.innerHTML = hits.slice(0, 8).map(([, , p]) => `<span class="round-chip${M.hist && M.hist.has(p.id) ? '' : ' muted'}" data-rkp="${Number(p.id)}">${esc(p.username)}${M.hist && M.hist.has(p.id) ? '' : ' · no history yet'}</span>`).join('') || '<span class="muted small">No player of this tournament matches.</span>';
  }
  function rkSelect(pid, scroll) {
    const rk = S.rk, M = S.M; if (!rk || !M || !rk.built) return;
    rk.player = pid; const p = M.playersById.get(pid);
    const inp = $('rkSearch'); if (inp && p) { inp.value = p.username; syncSearchClear(inp); } $('rkSug').innerHTML = '';
    rkRenderPlot(); rkRenderDrill();
    if (scroll) $('rkPlotWrap').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function rkPlotSpan(M, H) {
    const ref = rkRef(M) || (M.now || Date.now()), W = S.rk.params.windowDays, end = Math.max(rkEnd(M), ref + 7 * rkDay);
    if (S.rk.plotRange === 'all') return [Math.min(H.n ? H.t[0] * 1000 : ref - 365 * rkDay, ref - 30 * rkDay), M.now || Date.now()];
    if (S.rk.plotRange === '1y') return [ref - 365 * rkDay, end];
    return [ref - Math.max(W, 14) * rkDay * 1.15, end];
  }
  function rkRenderPlot() {
    const M = S.M, rk = S.rk; if (!M || !rk || !rk.built) return;
    $('rkPlotRange').innerHTML = RK_PLOT_RANGES.map(([l, k]) => `<span class="round-chip${rk.plotRange === k ? ' active' : ''}" data-rkprange="${k}">${l}</span>`).join('');
    const H = rk.player != null && M.hist ? M.hist.get(rk.player) : null, p = M.playersById.get(rk.player);
    const cv = rkCanvas('rkPlot', 300);
    if (!H || !cv) {
      $('rkPlotHead').innerHTML = rk.player != null && p ? `<span class="muted">${esc(p.username)}: no rating history loaded${M.hist && M.hist.size ? ' (not collected yet, or OGS has none)' : ''}.</span>` : '<span class="muted">Pick a player above, or click a name in the table below, in the standings, or anywhere else in the page.</span>';
      if (cv) { cv.g.fillStyle = RK_C.text; cv.g.textAlign = 'center'; cv.g.fillText('No player selected', cv.w / 2, cv.h / 2); }
      rk.plotState = null; return;
    }
    const { g, w, h } = cv, l = 48, r = 52, t = 10, b = 24, pw = w - l - r, ph = h - t - b;
    const [t0, t1] = rkPlotSpan(M, H), ref = rkRef(M), P = rk.params, bars = rkBars(M);
    const cols = Math.max(50, Math.floor(pw)), C = OGS.rankColumns(H, t0 / 1000, t1 / 1000, cols);
    let lo = 1e9, hi = -1e9; for (let c = 0; c < cols; c++) if (C.has[c]) { if (C.blo[c] < lo) lo = C.blo[c]; if (C.bhi[c] > hi) hi = C.bhi[c]; }
    if (!(hi > lo)) { lo = (H.n ? H.k[H.n - 1] : 10) - 2; hi = lo + 4; }
    if (bars) for (const k of [bars.lower, bars.upper]) { if (k > lo - 3 && k < hi + 3) { lo = Math.min(lo, k - 0.5); hi = Math.max(hi, k + 0.5); } }
    lo = Math.floor(lo - 0.5); hi = Math.ceil(hi + 0.5);
    const X = ms => l + (ms - t0) / (t1 - t0) * pw, Y = k => t + (1 - (k - lo) / (hi - lo)) * ph;
    rk.plotState = { H, t0, t1, l, r, w, lo, hi, X, Y };
    // window shading + grid
    if (ref) { g.fillStyle = 'rgba(210,153,34,.10)'; const xa = Math.max(l, X(ref - P.windowDays * rkDay)), xb = Math.min(w - r, X(ref)); if (xb > xa) g.fillRect(xa, t, xb - xa, ph); }
    g.strokeStyle = RK_C.grid; g.fillStyle = RK_C.text; g.lineWidth = 1; g.textAlign = 'right';
    const stepK = (hi - lo) / 8 <= 0.5 ? 0.5 : Math.max(1, Math.ceil((hi - lo) / 8)); // whole ranks, or halves when zoomed in
    for (let k = Math.ceil(lo / stepK) * stepK; k <= hi; k += stepK) { const y = Y(k); g.strokeStyle = RK_C.grid; g.beginPath(); g.setLineDash([2, 4]); g.moveTo(l, y); g.lineTo(w - r, y); g.stroke(); g.setLineDash([]); g.fillStyle = RK_C.text; g.textAlign = 'right'; g.fillText(Number.isInteger(k) ? rankLabel(k) : rkLbl(k), l - 6, y + 4); g.textAlign = 'left'; g.fillText(rkRate(k), w - r + 5, y + 4); }
    if (bars) for (const [k, lab] of [[bars.lower, 'lower bar'], [bars.upper, 'upper bar']]) { if (k < lo || k > hi) continue; const y = Y(k); g.strokeStyle = RK_C.violet; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(l, y); g.lineTo(w - r, y); g.stroke(); g.setLineDash([]); g.fillStyle = RK_C.violet; g.textAlign = 'left'; g.fillText(rkBarLabel(lab, k), l + 4, y - 3); }
    // deviation band, then the rank line
    g.fillStyle = 'rgba(88,166,255,.18)'; g.beginPath(); let started = false, lastC = -1;
    for (let c = 0; c < cols; c++) if (C.has[c]) { const x = l + (c + 0.5) / cols * pw; if (!started) { g.moveTo(x, Y(C.bhi[c])); started = true; } else g.lineTo(x, Y(C.bhi[c])); lastC = c; }
    for (let c = lastC; c >= 0; c--) if (C.has[c]) g.lineTo(l + (c + 0.5) / cols * pw, Y(C.blo[c]));
    g.closePath(); g.fill();
    g.strokeStyle = RK_C.accent; g.lineWidth = 1.6; g.beginPath(); started = false;
    for (let c = 0; c < cols; c++) { if (!C.has[c]) continue; const x = l + (c + 0.5) / cols * pw; const y1 = Y((C.lo[c] + C.hi[c]) / 2); if (!started) { g.moveTo(x, y1); started = true; } else g.lineTo(x, y1); }
    g.stroke();
    g.lineWidth = 1; g.strokeStyle = 'rgba(88,166,255,.9)'; g.beginPath(); for (let c = 0; c < cols; c++) { if (!C.has[c] || C.hi[c] - C.lo[c] < 0.05) continue; const x = l + (c + 0.5) / cols * pw; g.moveTo(x, Y(C.lo[c])); g.lineTo(x, Y(C.hi[c])); } g.stroke();
    // lost games as ticks along the bottom (one per pixel column per kind)
    const i0 = OGS.histIdxAt(H, t0 / 1000) + 1, i1 = OGS.histIdxAt(H, t1 / 1000);
    const seenL = new Uint8Array(cols);
    for (let i = Math.max(0, i0); i <= i1; i++) {
      if (H.w[i] !== 0) continue;
      seenL[Math.min(cols - 1, Math.max(0, Math.floor((H.t[i] * 1000 - t0) / (t1 - t0) * cols)))] = 1;
    }
    g.lineWidth = 1; g.strokeStyle = RK_C.red; g.beginPath(); for (let c = 0; c < cols; c++) if (seenL[c]) { const x = l + (c + 0.5) / cols * pw; g.moveTo(x, h - b); g.lineTo(x, h - b - 8); } g.stroke();
    const vline = (ms, color, dash, label) => { if (ms < t0 || ms > t1) return; const x = X(ms); g.strokeStyle = color; g.lineWidth = 1.5; g.setLineDash(dash); g.beginPath(); g.moveTo(x, t); g.lineTo(x, h - b); g.stroke(); g.setLineDash([]); if (label) { g.fillStyle = color; g.textAlign = x > w - 90 ? 'right' : 'left'; g.fillText(label, x + (x > w - 90 ? -4 : 4), t + 11); } };
    for (const ri of M.roundInfo || []) if (ri.start) vline(ri.start, 'rgba(139,155,180,.7)', [2, 3], 'R' + ri.n);
    if (M.t && M.t.started && ref && Math.abs(M.t.started - ref) > rkDay) vline(M.t.started, RK_C.green, [3, 3], null);
    if (ref) vline(ref, RK_C.green, [], 'start');
    if (ref) vline(ref - P.windowDays * rkDay, RK_C.amber, [4, 3], null);
    const endMs = rkEnd(M); if (endMs > ref && endMs < t1) vline(endMs, 'rgba(139,155,180,.9)', [6, 3], M.t.ended ? 'end' : 'now');
    rkTicksX(g, t0, t1, X, h - 6, l, w - r);
    const s = ref ? OGS.rankSummary(H, ref, endMs, P) : null;
    const sp = M.playersById.get(H.id);
    rk.plotState.stats = s;
    const chg = v => v == null ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2);
    $('rkPlotHead').innerHTML = `<b>${sp ? esc(sp.username) : '#' + Number(H.id)}</b> · ${fmtInt(H.n)} rated games on record${s ? ` · rank at the start <b>${esc(rkLbl(s.kStart))}</b>${s.kBefore != null ? ` · ${P.windowDays} days earlier ${esc(rkLbl(s.kBefore))} (change ${chg(s.changeBefore)})` : ''} · ${M.t.ended ? 'at the end' : 'latest'} ${esc(rkLbl(s.kEnd))} (change since start ${chg(s.changeDuring)}) · games in the ${P.windowDays} days before the start: ${s.gn} (${s.gl} lost)` : ' · no rating before the reference date'}${sp ? ` · <a href="https://online-go.com/player/${Number(H.id)}" target="_blank" rel="noopener">OGS profile ↗</a>` : ''}`;
  }
  function rkTip(ev) {
    const ps = S.rk.plotState, tip = $('rkTip'); if (!ps) { tip.classList.add('hidden'); return; }
    const c = $('rkPlot'), rc = c.getBoundingClientRect(), x = ev.clientX - rc.left;
    if (x < ps.l || x > ps.w - ps.r) { tip.classList.add('hidden'); return; }
    const tms = ps.t0 + (x - ps.l) / (ps.w - ps.l - ps.r) * (ps.t1 - ps.t0), H = ps.H, i = OGS.histIdxAt(H, tms / 1000);
    if (i < 0) { tip.innerHTML = `${esc(rkDate(tms))}<br><span class="muted">no rating yet</span>`; }
    else {
      const res = H.w[i] === 1 ? 'won' : H.w[i] === 0 ? 'lost' : H.w[i] < 0 ? 'initial rating' : 'drew';
      tip.innerHTML = `<b>${esc(rkDate(tms))}</b><br>last game ${esc(rkDate(H.t[i] * 1000))}: ${res}${H.w[i] >= 0 && H.o[i] ? ` vs ${esc(rankLabel(OGS.ratingToRank(H.o[i])))} (${H.o[i]})` : ''}${H.h[i] ? ` · handicap ${H.h[i]}` : ''}<br>rank ${esc(rkLbl(H.k[i]))} · rating ${H.r[i].toFixed(0)} ± ${H.d[i].toFixed(0)}`;
    }
    tip.classList.remove('hidden');
    const wrapW = c.parentElement.clientWidth; tip.style.left = Math.min(wrapW - 250, Math.max(4, x + 12)) + 'px'; tip.style.top = '12px';
  }

  /* ---------- 3. the table: neutral columns, no scores ---------- */
  function rkTable(M) {
    const rk = S.rk, ref = rkRef(M); if (!ref) return null;
    const end = rkEnd(M), key = [ref, end, JSON.stringify(rk.params), M.histVer].join('|');
    if (rk.tblMemo && rk.tblMemo.key === key) return rk.tblMemo;
    const res = OGS.rankTable(rkHists(M), ref, end, rk.params); res.key = key; res.ref = ref; res.end = end;
    rk.tblMemo = res; return res;
  }
  const chgHtml = v => v == null ? '—' : `<span style="color:${v > 0.005 ? RK_C.green : v < -0.005 ? RK_C.red : 'inherit'}">${(v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2)}</span>`;
  function rkRenderTable() {
    const M = S.M, rk = S.rk; if (!M || !M.hist || !M.hist.size) return;
    const res = rkTable(M), P = rk.params;
    const ex = $('rkExplain');
    if (!res) { ex.textContent = 'This tournament has no start date yet, so there is nothing to compare against.'; $('rkTable').innerHTML = ''; $('rkSummary').innerHTML = ''; return; }
    ex.innerHTML = `Reference date: <b>${esc(rkDate(res.ref))}</b> ${rk.refT ? '(chosen by you)' : (M.t.timeStart ? '(the tournament\'s scheduled start)' : '(the time it started)')}. OGS does not say when each player registered, so everyone is compared at this date. "Change" is in ranks (positive = rank rose). The "end" columns use ${M.t.ended ? 'the tournament\'s end' : 'today'} (${esc(rkDate(res.end))}).`;
    const f = res.field, fmtMed = v => v == null ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2);
    $('rkSummary').innerHTML = `<b>${fmtInt(f.n)}</b> of ${fmtInt(M.hist.size)} players have a rating at the reference date. Median change in the ${P.windowDays} days before the start: <b>${fmtMed(f.medianBefore)}</b> ranks; median change from the start to ${M.t.ended ? 'the end' : 'today'}: <b>${fmtMed(f.medianDuring)}</b>.${M.hist.size < (M.playersById ? M.playersById.size : 0) ? ` <span class="muted">(Histories still being collected: ${fmtInt(M.hist.size)} of ${fmtInt(M.playersById.size)}.)</span>` : ''}`;
    const nameOf = id => { const p = M.playersById.get(id); return p ? p.username : '#' + id; };
    let rows = res.rows;
    if (rk.tFilter) rows = rows.filter(r => nameOf(r.id).toLowerCase().includes(rk.tFilter));
    const key = rk.sort, dir = rk.sortDir, nz = v => v == null ? -1e9 : v;
    const val = { name: r => nameOf(r.id).toLowerCase(), rank: r => r.kStart, before: r => nz(r.kBefore), cb: r => nz(r.changeBefore), end: r => r.kEnd, cd: r => r.changeDuring, gn: r => r.gn, gl: r => r.gl, dn: r => r.dn, dl: r => r.dl }[key] || (r => r.kStart);
    rows = rows.slice().sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * dir || (a.id - b.id); });
    const shown = rows.slice(0, rk.limit);
    const th = (k, l, tt) => `<th data-rksort="${k}" style="cursor:pointer" title="${esc(tt || 'Sort')}">${l}${rk.sort === k ? (rk.sortDir < 0 ? ' ▾' : ' ▴') : ''}</th>`;
    const endWord = M.t.ended ? 'End' : 'Latest';
    let s = `<table><thead><tr>${th('name', 'Player')}${th('rank', 'Rank at start')}${th('before', P.windowDays + ' d before')}${th('cb', 'Change before')}${th('end', endWord + ' rank')}${th('cd', 'Change since start')}${th('gn', 'Games before', 'Rated games in the window before the start')}${th('gl', 'Lost before')}${th('dn', 'Games since', 'Rated games from the start on')}${th('dl', 'Lost since')}</tr></thead><tbody>`;
    for (const r of shown) {
      s += `<tr class="clickable${rk.player === r.id ? ' sel' : ''}" data-rkp="${Number(r.id)}"><td>${esc(nameOf(r.id))}</td><td>${esc(rkLbl(r.kStart))}${r.settling ? ' <span class="badge b-mut" title="rating deviation 160 or more: OGS shows this rank as provisional">provisional</span>' : ''}</td><td>${r.kBefore == null ? '—' : esc(rankLabel(r.kBefore))}</td><td>${chgHtml(r.changeBefore)}</td><td>${esc(rankLabel(r.kEnd))}</td><td>${chgHtml(r.changeDuring)}</td><td>${r.gn}</td><td>${r.gl}</td><td>${r.dn}</td><td>${r.dl}</td></tr>`;
    }
    s += '</tbody></table>';
    if (!shown.length) s = '<div class="muted" style="padding:10px">No players match.</div>';
    else if (rows.length > shown.length) s += `<div style="padding:8px"><button type="button" class="secondary" data-rkmore="1">Show ${Math.min(200, rows.length - shown.length)} more (${fmtInt(rows.length - shown.length)} not shown)</button></div>`;
    $('rkTable').innerHTML = s;
    rkRenderDrill();
  }
  function rkRenderDrill() {
    const M = S.M, rk = S.rk, el = $('rkDrill'); if (!el || !M || !M.hist) return;
    const H = rk.player != null ? M.hist.get(rk.player) : null, ref = rkRef(M);
    if (!H || !ref) { el.innerHTML = ''; return; }
    const L = OGS.rankGames(H, ref, rk.params), p = M.playersById.get(H.id);
    el.innerHTML = `<h3 style="margin-top:14px">${esc(p ? p.username : '#' + H.id)}: rated games in the ${rk.params.windowDays} days before ${esc(rkDate(ref))}</h3>` + (L.length ? `<div class="scroll" style="max-height:260px"><table><thead><tr><th>Date</th><th>Result</th><th>Rank before</th><th>Opponent</th><th>Handicap</th><th>Rank after</th></tr></thead><tbody>${L.slice().reverse().slice(0, 200).map(x => `<tr><td>${esc(rkDate(x.t))}</td><td>${x.drew ? 'draw' : x.won ? 'won' : 'lost'}</td><td>${esc(rkLbl(x.before))}</td><td>${x.oppK == null ? '—' : esc(rankLabel(x.oppK))}</td><td>${x.handicap || 'even'}</td><td>${esc(rkLbl(x.after))}</td></tr>`).join('')}</tbody></table></div>` : '<div class="muted small">No rated games in that window.</div>');
  }
  /* other places in the page that select a player (standings, leaderboard, …) also point this card's plot at them */
  function rkFollow(pid) { if (S.rk && S.rk.built && rkOK()) { S.rk.player = pid; const p = S.M && S.M.playersById.get(pid); const inp = $('rkSearch'); if (inp && p) { inp.value = p.username; syncSearchClear(inp); } if (S.M.hist && S.M.hist.size) { rkRenderPlot(); rkRenderDrill(); } } }
