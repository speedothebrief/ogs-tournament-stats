#!/bin/bash
# Assemble the single-file app from src/ parts
set -e
cd "$(dirname "$0")"
cat src/3a_ui.js src/3b_ui.js src/3c_ui.js src/3d_ui.js src/3e_ui.js src/3g_ui.js src/3f_ui.js > src/3_ui.js
{ cat src/1_head.html; echo '<script>'; cat src/2_engine.js; echo; cat src/3_ui.js; echo '</script>'; echo '</body>'; echo '</html>'; } > ogs-tournament-stats.html
echo "built $(wc -c < ogs-tournament-stats.html) bytes"
