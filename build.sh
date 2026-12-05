#!/bin/bash
# Assemble the single-file app from src/ parts.
# Version info (shown in the page footer and in /api/health):
#   version = contents of VERSION
#   commit  = $GIT_SHA (Docker build-arg / CI), else `git rev-parse --short HEAD`, else "dev"
#   built   = $BUILD_DATE, else today's UTC date
set -e
cd "$(dirname "$0")"
VERSION="$(tr -d '[:space:]' < VERSION 2>/dev/null || true)"; VERSION="${VERSION:-0.0.0}"
SHA="${GIT_SHA:-}"
if [ -z "$SHA" ] || [ "$SHA" = "dev" ]; then SHA="$(git rev-parse --short HEAD 2>/dev/null || true)"; fi
SHA="${SHA:-dev}"
[ "${#SHA}" -gt 7 ] && SHA="${SHA:0:7}"
SHA="$(printf '%s' "$SHA" | tr -cd 'A-Za-z0-9._-')"; SHA="${SHA:-dev}"
BUILT="${BUILD_DATE:-$(date -u +%Y-%m-%d)}"
BUILT="$(printf '%s' "$BUILT" | tr -cd 'A-Za-z0-9:._-')"
LABEL="v$VERSION · $SHA · $BUILT"
cat src/3a_ui.js src/3b_ui.js src/3c_ui.js src/3d_ui.js src/3e_ui.js src/3g_ui.js src/3h_ui.js src/3i_ui.js src/3j_ui.js src/3f_ui.js > src/3_ui.js
{ cat src/1_head.html | sed "s|__BUILD_LABEL__|$LABEL|g"; echo '<script>'; cat src/2_engine.js; echo; cat src/3_ui.js; echo '</script>'; echo '</body>'; echo '</html>'; } > ogs-tournament-stats.html
printf '{"version":"%s","commit":"%s","built":"%s"}\n' "$VERSION" "$SHA" "$BUILT" > version.json
echo "built $(wc -c < ogs-tournament-stats.html) bytes ($LABEL)"
