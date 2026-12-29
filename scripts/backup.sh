#!/usr/bin/env bash
# Saves the database (uploaded files are in it) to backups/ and keeps 14 days.   bash scripts/backup.sh
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
mkdir -p backups
file="backups/vega-$(date +%Y%m%d-%H%M%S).dump"
trap 'rm -f "$file.part"' EXIT
docker compose exec -T db pg_dump -U vega -d vega -Fc > "$file.part"
mv "$file.part" "$file"
# Only reached when the new backup worked
find backups -maxdepth 1 -name 'vega-*.dump' -mtime +14 -delete
echo "Saved $file ($(du -h "$file" | cut -f1))"
