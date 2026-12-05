# OGS tournament stats

A page that loads an [Online-Go.com](https://online-go.com) correspondence tournament, shows standings, highlights and trophies, and estimates when the next round will start.

A small Node service in a container serves the page and keeps a shared cache on the NAS. A tournament is fetched only when someone asks for it — nothing is re-crawled on a timer. Once a request starts, the server keeps loading every game even if that person leaves, so the next visitor gets the cached data immediately.

This repo is set up so you push to GitHub, an Action publishes a container image, and the Synology NAS pulls that image. The intended public URL is `http://wardenfam.com/ogs-stats/`.

If the container is not running (or you open a built HTML file directly in a browser), the page still works. It talks to OGS itself and remembers finished games in that browser.

## First-time setup

### 1. Put this on GitHub

1. On GitHub, create a new **public** repository named `ogs-tournament-stats` (any name is fine; the image will follow the repo name).
2. From this folder on your computer:

   ```
   git remote add origin https://github.com/YOUR_GITHUB_USERNAME/ogs-tournament-stats.git
   git branch -M main
   git push -u origin main
   ```

3. Open the repo’s **Actions** tab and wait until **Publish image** finishes.
4. Open **Packages**, select `ogs-tournament-stats`, then **Package settings**. Set the package visibility to **Public**. The first image is often private even when the repo is public; Watchtower and the NAS cannot pull a private package without a login.

The published image is `ghcr.io/YOUR_GITHUB_USERNAME/ogs-tournament-stats:latest` (plus a `sha-…` tag for the commit). Use lowercase in the name.

### 2. Start the container on the NAS

1. SSH in, or use File Station, and create the cache folder (once):

   `/volume1/docker/ogs-tournament-stats/data`

   If your share is not `/volume1`, change both this folder and the volume path in the compose file.

2. Copy `docker-compose.yml` from this repo. Replace `YOUR_GITHUB_USERNAME` with your GitHub username or organization, in lowercase.

3. In **Container Manager** → **Project** → **Create**, point at the folder that contains that compose file, and start it.

4. The app listens on `127.0.0.1:8787` (localhost only). Apache on the same NAS will reach it. To try it without Apache, temporarily change the ports line to `"8787:8787"` and open `http://<nas>:8787/`.

### 3. Serve it at `/ogs-stats/` on port 80

DSM’s built-in reverse proxy (Control Panel → Login Portal → Advanced) matches a **hostname and port**, not a URL path. It cannot put this app at `http://wardenfam.com/ogs-stats/`. Path-based routing has to go through **Web Station’s Apache**.

A ready-to-use snippet is in `deploy/ogs-stats.apache.conf`. It:

- redirects `/ogs-stats` to `/ogs-stats/` (the trailing slash matters)
- proxies `/ogs-stats/` to `http://127.0.0.1:8787/`, stripping the prefix
- turns off request buffering and raises the proxy timeout so the live-progress stream is not cut off

**Where to put that file is something you should confirm on the NAS.** I do not have access to your DS918 or your exact DSM / Web Station version, so the following is what Synology Apache 2.4 setups commonly use, not a guaranteed path for every DSM 7.2 install.

Typical layout (reported for Synology Apache 2.4):

- Main config: `/usr/local/etc/apache24/conf/httpd24.conf` (often a symlink into `/var/packages/Apache2.4/…`). It usually ends with `IncludeOptional sites-enabled/*.conf`.
- Custom files that survive Web Station edits: `/usr/local/etc/apache24/sites-enabled/`. Add a **new** file there, for example `ogs-stats.conf`. Do **not** edit `httpd-vhost.conf` or `webstation-default.conf`; Web Station rewrites those.

I have **not** verified the older-looking path `/usr/local/etc/httpd/conf/extra` on current Synology Apache 2.4; the package name and folder I found in public write-ups is `apache24`.

On many DSM systems nginx listens on port 80 and hands Apache-backed Web Station sites to Apache on a local port. In that layout this Apache snippet still applies, as long as requests for `wardenfam.com` reach Apache. If `/ogs-stats/` never hits Apache, the snippet will have no effect.

Checks, over SSH (adjust if your paths differ):

```
# Does Apache include sites-enabled?
grep -n IncludeOptional /usr/local/etc/apache24/conf/httpd24.conf

# Are the proxy modules already loaded?
grep -n proxy_ /usr/local/etc/apache24/conf/httpd24.conf
# and/or, if your Apache binary is on the PATH:
sudo apachectl -M 2>/dev/null | grep proxy

# After installing the snippet and restarting Apache:
curl -sI http://127.0.0.1/ogs-stats
curl -s http://127.0.0.1/ogs-stats/api/health
```

The first should redirect to `/ogs-stats/`. The second should return JSON with `"ok": true`.

If Apache will not start after you add the file, the `LoadModule` lines in the snippet may disagree with your NAS (wrong path, or the module is already loaded in a way that conflicts). Comment those lines out and rely on whatever `httpd24.conf` already loads, or load only `proxy_http_module` if `proxy_module` is present and `proxy_http_module` is not. A 2021 snapshot of Synology’s `httpd24.conf` loaded `mod_proxy` and `mod_proxy_fcgi` but the excerpt did not show `mod_proxy_http`; you need `mod_proxy_http` for this proxy.

Restart Apache from Package Center (Apache HTTP Server 2.4 → Stop / Run), or try one of these — the exact service name varies by DSM version, so treat them as things to try, not as a known fact for your box:

```
sudo synoservice --restart pkgctl-Apache2.4
sudo synosystemctl restart pkg-apache24
```

Then open `http://wardenfam.com/ogs-stats/`.

## Updates

Push to `main`. GitHub Actions builds a new `:latest` image. If you left the optional Watchtower service in the compose file, it checks every five minutes and updates only this container (the enable label). To update by hand: in Container Manager, pull the `:latest` image and restart the project.

The `data` volume is left alone, so the cache is kept.

## Refresh policy: open games once a day (v1.4.0)

Per tournament, open games, the tournament status, the round tables and the player list are fetched from OGS **at most once per 24 hours**. A visit (or reload) inside that window is answered entirely from the cache, however old the records are, and sends no request to OGS for open games; the page says so ("Cached data, last refreshed 3h 14m ago. Next refresh available in 20h 45m"). The first visit after 24 hours refreshes the open games, status, rounds and players once; finished games are immutable and are never fetched again. A tournament nobody has seen before still loads completely, and a crawl that was interrupted (restart, error) resumes: an open refresh is finished without repeating what it already fetched, and a game record missing altogether is fetched even inside the window.

- *Where it is kept.* `refreshedAt` (when the last refresh completed) and `cycleStartedAt` (set while one is under way) in the crawl state file `data/crawls/<id>.json`, so it survives restarts. Files from older versions keep working: a finished crawl counts as refreshed when it finished.
- *Settings.* `REFRESH_HOURS` (default 24) is the window; `REFRESH_MIN_MINUTES` (default 60) is the shortest time between a refresh and a manual one. Invalid or non-positive values fall back to the defaults. `GET /api/health` shows both.
- *Refresh now.* A button in the note, shown only when the last refresh is at least `REFRESH_MIN_MINUTES` old (otherwise it says when it becomes available). It is `POST /api/tournaments/<id>/refresh` with the header `X-OGS-Refresh: 1` (429 + `Retry-After` inside the minimum interval); it starts a refresh of the open games like the daily one and the page reloads.
- *How requests find their tournament.* The page sends `X-OGS-Tournament: <id>` with its API requests, because game and player requests carry no tournament id; requests without it (other clients) keep the old short TTLs (5 min status/rounds, 10 min players/open games). The rating-history crawl has its own 7-day TTL, and the player list it reads is taken from the cache at any age.
- *Cache sweep.* Records past their TTL are now kept for a day beyond the window instead of being swept at once, so the gate can serve them; the size cap still evicts least-recently-used first.
- *Browser-only mode (no Node server).* The same rule runs on the browser's own cache (IndexedDB): a mark `x:<id>` is written when a full pass has loaded the open data, and within 24 hours the page reads records past their TTL instead of fetching (a missing record is still fetched). "Refresh now" needs one hour since the last refresh and clears the browser's copy of the tournament's open data before reloading. The window is `OGS.configure({ refreshMs, minForceMs })`.
- *Tests.* `node tests/check-refresh.cjs` (mock OGS, injected clock, restart, env, HTTP endpoint) and `node tests/check-refresh-browser.cjs`.

## Scrolling lists keep their place (v1.4.1)

The cards are redrawn while games stream in (Next round, Rounds, Dashboard, Highlights, Trophies, Overview, the rank table), and a redraw replaces the card's HTML. Until 1.4.0 that sent every list inside it (the open-games list under Next round, a round's games, standings) back to the top within a second or two of scrolling. Each render function is now wrapped (`keepView` in `src/3f_ui.js`): it restores the scroll offsets of the `.scroll` panels in its card, open `<details>` and the focused field after drawing; a panel whose content changed on purpose (another player, round or filter) starts at the top. `node tests/check-scroll.mjs` (headless Chrome on a mock-OGS server) scrolls three lists, redraws, and asserts scrollTop is unchanged; with `--raw` it redraws without the fix and the same checks fail.

## Changing the cache size

The default ceiling is 10 GB. In `docker-compose.yml`, set `CACHE_CAP_GB` and recreate the project. `CACHE_CAP_BYTES` wins if both are set.

## Test locally

Three paths, before you touch the NAS. `./build.sh` still assembles `ogs-tournament-stats.html` from `src/` for local use; that file is not committed. The container image runs the same build during `docker build`.

### 1. Plain Node

No Docker. Node 20 or later:

```
./build.sh
DATA_DIR=./data PORT=8787 CACHE_CAP_GB=10 node server/server.js
```

Open `http://127.0.0.1:8787/`.

**Round dashboard.** A card of panels modelled on the stats the tournament director posts on the forum (games pie and progress, players by status and players gone over time, leaderboard ranks, games performance and performance index, completed games per player and per group, daily averages), for any round. Groups come from the pairings, and the players-gone dates are approximate because OGS only reports the current flag; the card explains both. Groups panels hide on rounds that are not made of groups.

**Rank history (v1.3.0; split in v1.4.3).** The *Rank history* card is about the whole field: how many of the tournament's players had each rank on each date, from a window before the start through the tournament (heat map with median and 10–90% lines, a date slider, key-date buttons, a histogram for the chosen date compared with the start), plus the reference date / days-before settings and the field's median changes. One player's rank history is in the **Player view** (click a name anywhere): rank plot (± rating-deviation band, lost games, tournament start, round starts and McMahon bars marked, rating on the right axis), a five-figure summary (rank at the start, N days before and the change, latest/end rank and the change since the start, games and losses before and since) and the rated games of the window before the start. There is no second player list: the old player search box and the sortable all-players table were removed (the standings already list the players). Nothing is scored or flagged.

- *Source.* OGS publishes a player's whole rating history as tab-separated text at `https://online-go.com/termination-api/player/<id>/v5-rating-history?speed=overall&size=0` (one row per rated game, rating **after** the game). It sends no CORS headers, so a browser cannot fetch it: the card needs the cache server and says so when opened as a plain file. `speed=correspondence` also exists; the app uses `overall` because that is what OGS's own `ranking` field (and so the tournament's player list) is derived from.
- *Rank <-> rating.* Both directions, with the constants OGS uses itself (`src/lib/rank_utils.ts` in online-go.com: `A = 525`, `C = 23.15`, ratings clamped to 100…6000): `rank = ln(rating / 525) × 23.15` and `rating = 525 × exp(rank / 23.15)` (`OGS.ratingToRank`, `OGS.rankToRating`). Ranks are fractional; whole numbers are the labels: 0 = 30k … 29 = 1k, 30 = 1d … 38 = 9d, so 1d starts at rating ≈ 1,918 and the McMahon bars of 59567 (rank values 24 and 28 = 6k and 2k) sit at ratings ≈ 1,480 and ≈ 1,760. `OGS.rankLabel` gives the whole label, `OGS.rankTenths` the fraction exactly as OGS prints it (kyu = ceil((30 − r)·10)/10, dan = floor((r − 29)·10)/10; e.g. 18.97 → "11.1k", 30.4 → "1.4d"). Plots label axes in ranks with the matching rating on the right and the bars with both. *The API clamps.* The `ranking` field the OGS API returns is `bounded_rank`, the rank limited to 25k…9d (`MinRank = 5`, `MaxRank = 38` in `rank_utils.ts`), so ratings below ≈ 652 report 5 and above ≈ 2,710 report 38 (a 434-rated account is `ranking` 5, formula −4.4). The plots use the unclamped rank (`OGS.boundedRank` is the clamp) so such players show where they are. *Validation* (`tests/check-rankformula.cjs`, runs offline): `ranking` equals `boundedRank(ratingToRank(ratings.overall.rating))` to < 1e-9 for 54 accounts saved in `tests/fixtures/ogs-rank-samples.json` (public values from `/api/v1/players/<id>/full` and the players list: ratings 434 … 2802, 8.0 … 37.9 unclamped = 23k … 8d, incl. the 1k/1d boundary, 6 weak accounts clamped at 5, one 2802 account clamped at 38) and for all 2,230 players of tournament 59567 (2,205 unclamped, 25 clamped, max difference 7e-15); rating → rank → rating round trip worst relative error 6e-16 (ratings 100–6000), rank → rating → rank worst 7e-15 (ranks −38…56; outside 100…6000 the rating clamp makes it not invertible); labels: the 54 API values and 817 other values compared with a line-for-line port of OGS's `rankString`, all identical, including the boundary (29.999 → 1k, 30.0 → 1d). The older `850·exp(0.032·r)` scale of some third-party scripts does not match the current API (player 1: rating 1191.36 has `ranking` 18.9703; the old scale gives 10.55), so it is not used.
- *Reference date.* OGS does not publish when a player registered, so everyone is compared at the tournament's scheduled start (`time_start`, else `started`). A date box lets you pick another one.
- *Server.* `POST /api/tournaments/<id>/ratings/start` starts (or resumes) a background crawl of every player's history through the same polite queue as everything else (about 1.6 requests/s shared, 429 back-off, resumes after a restart, failed players retried once at the end); `GET …/ratings/status` and `GET …/ratings?since=N&limit=M` (gzipped) feed the page. Histories are stored under the new cache key `h:<playerId>` (file `kv/h_<id>.json`, compact rows `[ended, rating, deviation, opponentRating, outcome, handicap]`, kept 7 days, `HISTORY_TTL_HOURS` to change). Existing cache keys and files are untouched; a v1.1.0/v1.2.0 data directory works as is, and an older server simply ignores the `h_` files.
- *Size/time.* About 23 KB per player on disk and 8 KB on the wire (gzip) on average — roughly 50 MB / 18 MB for a 2,233-player field — and about 25 minutes at the polite rate.
- *Rating changes have many causes* (breaks, a new account settling, real change in strength, pool-wide shifts); the numbers describe, they do not explain.

**Version indicator.** The footer shows `v<VERSION> · <short commit> · <build date>`, and `/api/health` returns `version`, `commit` and `built`. `build.sh` reads `VERSION`, takes the commit from `GIT_SHA` (the Docker build-arg, which the GitHub Actions workflow sets to `github.sha`) or `git rev-parse --short HEAD`, and falls back to `dev`. Bump the number in `VERSION` when you want a new one.

### 2. Docker, no path prefix

```
docker compose -f docker-compose.local.yml up --build
```

Open `http://127.0.0.1:8787/`. The NAS compose file has no `build:` step (it pulls the published image), so this local file is the one that builds from `src/`.

### 3. Docker, same path as the NAS

This is the closest rehearsal of `http://wardenfam.com/ogs-stats/`. It starts the app and an Apache 2.4 container with the same redirect, ProxyPass, and streaming settings as `deploy/ogs-stats.apache.conf` (the backend host is the sibling container, not `127.0.0.1`, which would only work when Apache and the app share a host).

```
docker compose -f docker-compose.test.yml up --build
```

Open `http://localhost:8080/ogs-stats/`. Then either click through a tournament and watch live progress, or run:

```
./deploy/test-ogs-stats-proxy.sh
```

That script checks that `/ogs-stats` redirects to `/ogs-stats/`, that `/ogs-stats/api/health` is healthy, and that the live-progress event stream starts.

## What the cache will and will not do

- It only fetches a tournament when someone asks for that tournament.
- It only proxies the OGS API paths this page needs (tournament, rounds, the player list, games, players' active games, rating histories). Other paths are rejected.
- A full load of a very large tournament (around 10,000 games) can take on the order of a couple of hours the first time, because the service is careful with OGS rate limits. After that, visits are fast.
- If you stop the container, an unfinished crawl is saved and resumes when it starts again.

## Scoring-phase games in the round-end prediction (v1.4.2)

A game in the scoring (stone removal) phase used to be modelled like a game still being played. In the default analog model it has no
comparable finished game when it is longer than all of them (a 337-move game in tournament 135150), so it was assumed to stall for
`clock + vacation bank` (about 50 days), and it came out as "the last game" in 54% of runs (97% later in the round, when fewer games are open).
In reality the players' clocks are paused in that phase and OGS gives them 24 hours (`clock.stone_removal_expiration`, always
`paused_since + 86,401 s` in the live records) to agree on the marks.

Now (`scoringPlan` / `scoringDraw` in `src/2_engine.js`):
- the end of a scoring game is drawn from finished games of the same tournament that ended by score (two final passes), taking the time from the second pass
  to the end, among those still scoring after the same time (135150: 28 samples, median 0.65 h, max 15.6 h), and never later than the scoring timer;
- with no comparable sample it ends at the timer; a timer already in the past (old cached data) means "ends now";
- a player changing the marks restarts the timer; that is not modelled (assumption stated in "How we estimate");
- the clock of a paused game (vacation, pause, scoring) is not charged for the time since the pause began, also when the pause began before the opponent's last move;
- an unpaused game whose clock already ran out is counted as ending now.

Tests: `node tests/check-scoring.cjs` (synthetic scoring, paused and expired games; both models; worker identical to main thread).

## One player's rank history on demand (v1.4.3)

The Player view asks the cache server for just that player: `GET /api/tournaments/<id>/ratings/player/<playerId>` returns the compact history (`{id, f, n, rows, cached}`).
- A fresh cached history (from the full crawl or an earlier request) is returned with no OGS request.
- Otherwise it is fetched through the same polite queue at the front (priority 0; the crawl uses 7) and stored under the same `h:<id>` key, so the crawl never asks for it again; one in-flight fetch per player is shared with the crawl.
- It works whether or not the full crawl was started, and does not start it. Only players of that tournament are served (404 otherwise), so it is not a general proxy.
- In the page the history is kept apart from the field set (`M.histOne` vs `M.hist`), so one player never looks like a field in the Rank history card. A failed fetch shows a *Try again* button (page redraws do not retry by themselves).
- Opened without the cache server, the Player view shows the *needs the cache server* note instead of the plot.

Tests: `node tests/check-rank-player.mjs [--shots <dir>]` (headless Chrome on a mock OGS: rank card has no player list, loading note then plot, one request per player, 404 for outsiders, full crawl fills the field card, scroll position kept, no-server message) and `node tests/check-ratings-server.cjs` (endpoint unit checks).

## The player list in one request (v1.5.0)

The tournament's player list (standings, points, SOS/SODOS, ranks, disqualified/withdrawn/eliminated flags) used to be read 100 players per request (`api/v1/tournaments/<id>/players?page_size=100&page=N`: 23 requests for tournament 59567). With the cache server it is now one request: `api/v1/tournaments/<id>/players/all/` is OGS's documented "all tournament players" call, which redirects to `termination-api/tournament/<id>/players`; the server asks that URL directly.
- *Same data.* The bulk answer is a map `{ "<player id>": { id, username, country, ratings.overall, ranking, professional, points, net_points, sos, sodos, rank, disqualified, resigned, eliminated } }` with real numbers and 0/1 flags (the pages send `"18.00000"` strings and booleans). It is adapted to exactly the records the pages gave; on real 59567 data, 100 players read both ways seconds apart were identical in every field the app reads. The pages also carry the tournament-entry record id and `tournament`, which the app never used.
- *Better data.* OGS's paged order is not stable between players with equal scores, so a list read page by page can repeat some players and miss others (59567, read Dec 2: 3 players twice, 3 missing). The bulk list has every player once. The paged fallback now also keeps each player once.
- *Fallback.* If the bulk call fails, times out (60 s) or returns something that is not that map, the page loads the paged list as before (the server does not cache a bad answer). Browser-only mode always uses the pages: the termination API sends no CORS header, so a browser cannot call it from another site.
- *Cache.* The bulk list is cached under `p:<id>:0`; pages keep `p:<id>:<page>`. Pages cached by older versions keep working: inside the daily refresh window the server answers the bulk request with 409 when it has the pages but no bulk record yet, and the page then reads the cached pages (no OGS request just because the version changed). The next daily refresh fetches the bulk list once; the old page records then expire as usual.
- The rating-history crawl reads its player ids from the same list (bulk record first, pages if that is all there is).

Tests: `node tests/check-players-bulk.cjs` (adapter on real 59567 samples, fallbacks, legacy pages, bad bodies), `node tests/check-refresh.cjs`, `node tests/check-ratings-server.cjs`.

## Games from the termination API (v1.5.1)

The cache server now fetches each game from `termination-api/game/<id>` instead of `api/v1/games/<id>` (the endpoint OGS's maintainer recommends for game data: https://forums.online-go.com/t/can-we-get-an-sgf-database-dump/38837). Browser-only mode still uses `api/v1/games/<id>` (the termination API sends no CORS header). `OGS_GAME_API=v1` switches the server back.
- *Same game data.* The termination record is the live game object that api/v1 wraps as `gamedata`: moves with their times, clock (incl. `stone_removal_expiration`, `paused_since`), `pause_control`, phase, time control, weekends, board size, handicap, komi, initial state, tournament round, outcome, winner. On real 135150 games fetched both ways seconds apart, the slimmed records and the prediction's clock analysis are identical; start/end times are whole seconds instead of microseconds (under 2 s apart). Who lost comes from `winner`.
- *Not in it:* `historical_ratings` (each player's rating when the game was played), `annulled`, and the players' countries. Ranks next to players in game rows, the game view, upsets and trophies now come from each player's **current** rank in the tournament's player list for every game, old and new records alike (Nathan's call); the predictions never used ranks. Countries already came from the player list. A game annulled for ratings counts with its result, as in the round tables (in a 59567 sample all 106 annulled games of 459 carry the same result there); the game view adds "(not rated: annulled on OGS)" when an older record says so. Visible effect: these games now appear in highlights, trophies and the Player view's results; many are early timeouts (OGS annuls the rating of games with too few moves), so some 'upsets' are no-shows (in the 135150 sample the biggest upset became a 0-move timeout).
- *Smaller, and conditional.* Live samples (gzip on the wire): 14-20% fewer bytes than api/v1 for six 135150 games fetched both ways (e.g. 3,645 vs 4,442 B), 24% for a finished one (2,560 vs 3,347 B). The server keeps the ETag OGS sends with each termination record and re-checks open games with `If-None-Match`; an unchanged game answers `304` with no body (verified live), and the stored record is kept with a new timestamp. The request rate is unchanged (same limiter): a 304 still costs one request, but no body.
- *Cache.* The key stays `g:<id>`; a record is wholly one shape or the other and the app reads both, so the finished games cached in the api/v1 shape keep working and are never fetched again. Only a termination record ever carries an ETag, so a 304 can only ever confirm a termination body; an open game cached in the api/v1 shape is refetched in full when it is due and replaced by the termination record.

Tests: `node tests/check-game-shapes.cjs` (real game pairs, prediction clock identical, ETag/304 crawl cycle, mixed cache), `node tests/check-refresh.cjs` (server over HTTP with a stubbed OGS, including the conditional refresh).

## Annulled games left out of the upset stats (v1.5.2)

Wins over higher-ranked players (Player view), the biggest upset (Highlights and Player view) and the Biggest Upset / Giant Slayer trophies leave out games annulled on OGS (Nathan's call). Everything else keeps them as in 1.5.1: round tables, winners, standings, other highlights and trophies.
- *Where "annulled" comes from*, first match wins: (1) OGS's `annulled` flag on the game record, when the record is an api/v1 one (finished games cached before 1.5.1, and browser-only mode); (2) an unranked game is never annulled; (3) the rating-history crawl: `GET /api/tournaments/<id>/ratings/annulled` reads the cached `h:` histories (no OGS request) and returns the tournament's game ids that appear as rated in some history plus, per history, the span it covers. A game in a history is not annulled; a finished ranked game missing from a history of either player fetched at least an hour after it ended counts as annulled. A game with none of these (neither player's history on the server yet) has no marker and still counts, as in 1.5.1; the Player view says how many such wins were not checked.
- *Why absence:* OGS's v5 rating history has an `annulled` column, but it was 0 on every row checked; annulled games are simply not listed (all 145 annulled games in the 59567 and 135150 samples are missing from both players' histories, and every non-annulled 135150 game is listed). Caveat: OGS also leaves out some games it never annulled. In the 2020-21 tournament 59567, 117 of the 140 non-annulled correspondence timeouts in the sample are missing from both histories (OGS does not rate them), so on termination-api records those are treated as annulled too. Where the api/v1 flag is present (as for all finished 59567 games cached before 1.5.1) it wins.
- *Stored histories:* `h:` records are now `v: 2` with the game id of each row (`g`) and any ids OGS marks annulled (`a`). Histories stored by earlier versions (no `g`) give no marker until they are refetched when stale (7 days); nothing is refetched early.
- *Measured* (scratch/v152/verify.cjs: real game records, real histories of every player in them): 59567 sample (459 games) wins over higher-ranked 147 → 103 (api/v1 flag) / 52 (history marker only, termination records); 135150 sample (130 games) 42 → 25 either way.

Tests: `node tests/check-annulled.cjs` (marker rules), `node tests/check-ratings.cjs` and `node tests/check-ratings-server.cjs` (v2 histories, the endpoint), `node tests/check-rank-player.mjs` (in the browser: markers arrive with each fetched history and the upset stats drop those games).

## Favorites and recently viewed tournaments (v1.6.0)

A bar on the left lists **Favorites** and **Recently viewed** tournaments (name and id; click to open). Star a tournament with ☆ Favorite next to its name in the overview, or with ☆ on a recent entry; ★ unstars. × removes an entry from the recent list.
- *Stored in the browser only* (`localStorage`, key `ogs-stats:tournaments:v1`), never on the server, so it works the same in browser-only mode and with the cache server. A tournament is recorded (id + name) once its details load; reloading a tournament refreshes its name. Recents: most recent first, one entry per tournament, at most 15. Favorites: newest star first, kept until unstarred (at most 100). Malformed stored data is dropped; if the browser refuses storage (private mode, quota), the lists work for the open page only and the bar says so. Two open tabs stay in step (the `storage` event).
- *Layout.* 1100 px and wider: a fixed 260 px column; « hides it and the ☰ Tournaments button in the header brings it back (remembered). Narrower: hidden; ☰ Tournaments (in the header and in the sticky section menu) opens it as a drawer over the page, which closes on a pick, on Escape or on a tap outside it.
- *Base path.* Entries link to `#<id>`, relative to the page, so they work under `/ogs-stats/` (Apache strips the prefix) and in browser-only mode. Also fixed in 1.6.0: with `BASE_PATH` or a proxy that forwards the full path, the generic OGS route (`/ogs-stats/api/v1/...`) answered 403; it now strips the mount like every other route. The shipped Apache snippet strips the prefix, so the live site was not affected.

Tests: `node tests/check-tourlist.cjs` (storage rules: order, de-duplication, cap, names, bad data, no/full storage) and `node tests/check-sidebar.mjs [--shots <dir>]` (headless Chrome behind an Apache-like `/ogs-stats/` proxy: record, star, remove, open, reload, collapse, narrow drawer; then browser-only mode from `file://`).
