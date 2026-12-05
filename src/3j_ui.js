  /* ---------- favorites & recently viewed (1.6.0) ----------
     Left-hand bar, stored in this browser only (OGS.createTourList over localStorage). Wide screens: a fixed column that can be
     collapsed (remembered). Narrow screens (< 1100 px): a drawer opened from the header or the section menu. Links are "#<id>", so they
     work under any base path (/ogs-stats/) and in browser-only mode. */
  const TL = OGS.createTourList((() => { try { return window.localStorage; } catch (e) { return null; } })());
  const sideMQ = window.matchMedia ? window.matchMedia('(max-width: 1099px)') : { matches: false, addEventListener() {} };
  const sideNarrow = () => !!sideMQ.matches;
  function sideCurId() { return (S.M && S.M.tid) || S.loadingTid || null; }
  function sideItem(e, kind, favIds, cur) {
    const fav = favIds.has(e.id), name = e.name || `Tournament ${e.id}`;
    const star = `<button type="button" class="side-btn star${fav ? ' on' : ''}" data-fav-btn="${e.id}" aria-pressed="${fav}" title="${fav ? 'Remove from favorites' : 'Add to favorites'}" aria-label="${fav ? 'Remove' : 'Add'} ${esc(name)} ${fav ? 'from' : 'to'} favorites">${fav ? '★' : '☆'}</button>`;
    const rm = kind === 'recent' ? `<button type="button" class="side-btn rm" data-recent-rm="${e.id}" title="Remove from recently viewed" aria-label="Remove ${esc(name)} from recently viewed">×</button>` : '';
    return `<li class="side-item${e.id === cur ? ' cur' : ''}"><a href="#${e.id}" data-tour="${e.id}" title="${esc(name)} (#${e.id})"${e.id === cur ? ' aria-current="page"' : ''}><span class="side-nm">${esc(name)}</span><span class="side-id">#${e.id}</span></a>${star}${rm}</li>`;
  }
  function renderSide() {
    const d = TL.get(), cur = sideCurId(), favIds = new Set(d.fav.map(x => x.id));
    $('sideFav').innerHTML = d.fav.length ? d.fav.map(e => sideItem(e, 'fav', favIds, cur)).join('') : '<li class="side-empty muted small">Star a tournament (☆ next to its name) to keep it here.</li>';
    $('sideRecent').innerHTML = d.recent.length ? d.recent.map(e => sideItem(e, 'recent', favIds, cur)).join('') : '<li class="side-empty muted small">Tournaments you open appear here.</li>';
    $('sideNote').textContent = TL.persistent() ? 'Saved in this browser only.' : 'This browser is not keeping site data, so these lists last only until the page is closed.';
    sideLayout();
  }
  function sideLayout() {
    const narrow = sideNarrow(), b = document.body;
    b.classList.toggle('side-collapsed', !narrow && TL.get().collapsed);
    if (!narrow) b.classList.remove('side-drawer');
    const shown = narrow ? b.classList.contains('side-drawer') : !b.classList.contains('side-collapsed');
    document.querySelectorAll('[data-side-open]').forEach(x => x.setAttribute('aria-expanded', String(shown)));
    $('side').setAttribute('aria-hidden', String(!shown));
    if ('inert' in $('side')) $('side').inert = !shown;
  }
  function sideOpen() { if (sideNarrow()) document.body.classList.add('side-drawer'); else TL.setCollapsed(false); sideLayout(); const a = $('side').querySelector('a,button'); if (a && sideNarrow()) a.focus(); }
  function sideClose() { if (sideNarrow()) document.body.classList.remove('side-drawer'); else TL.setCollapsed(true); sideLayout(); }
  function favName(id) {
    if (S.M && S.M.t && S.M.tid === id) return S.M.t.name;
    const d = TL.get(), e = d.fav.find(x => x.id === id) || d.recent.find(x => x.id === id); return e ? e.name : '';
  }
  function sideVisit(M) { if (M && M.t) { TL.visit({ id: M.tid || M.t.id, name: M.t.name }); renderSide(); } }
  function favButton(id) {
    const on = TL.isFav(id);
    return `<button type="button" class="fav-big${on ? ' on' : ''}" data-fav-btn="${Number(id)}" aria-pressed="${on}" title="${on ? 'Remove from favorites' : 'Add to favorites (kept in this browser)'}">${on ? '★ Favorite' : '☆ Favorite'}</button>`;
  }
  document.addEventListener('click', ev => {
    const t = ev.target.closest('[data-tour],[data-fav-btn],[data-recent-rm],[data-side-open],[data-side-close]'); if (!t) return;
    if (t.hasAttribute('data-tour')) {
      if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return; // let "open in new tab" work
      ev.preventDefault();
      const id = Number(t.dataset.tour);
      if (sideNarrow()) { document.body.classList.remove('side-drawer'); sideLayout(); }
      if (S.M && S.M.tid === id && !S.loading) { window.scrollTo({ top: 0 }); return; }
      $('tInput').value = String(id); load();
      return;
    }
    if (t.hasAttribute('data-fav-btn')) { const id = Number(t.dataset.favBtn); TL.toggleFav({ id, name: favName(id) }); renderSide(); if (S.M && S.M.tid === id) renderOverview(); return; }
    if (t.hasAttribute('data-recent-rm')) { TL.removeRecent(Number(t.dataset.recentRm)); renderSide(); return; }
    if (t.hasAttribute('data-side-open')) { ev.preventDefault(); if (sideNarrow() ? document.body.classList.contains('side-drawer') : !TL.get().collapsed) sideClose(); else sideOpen(); return; }
    if (t.hasAttribute('data-side-close')) { ev.preventDefault(); sideClose(); }
  });
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && document.body.classList.contains('side-drawer')) sideClose(); });
  window.addEventListener('storage', ev => { if (ev.key === TL.key) { renderSide(); if (S.M) renderOverview(); } }); // another tab changed the lists
  if (sideMQ.addEventListener) sideMQ.addEventListener('change', sideLayout);
  renderSide();

