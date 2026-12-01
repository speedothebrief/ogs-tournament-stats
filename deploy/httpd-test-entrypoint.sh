#!/bin/sh
# Used by docker-compose.test.yml to include the /ogs-stats/ proxy config.
set -e
conf=/usr/local/apache2/conf/httpd.conf
inc='Include conf/extra/ogs-stats.conf'
grep -q 'conf/extra/ogs-stats.conf' "$conf" || echo "$inc" >> "$conf"
exec httpd-foreground
