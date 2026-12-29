#!/usr/bin/env bash
# First start and every update:   bash scripts/deploy.sh
# Get new code first with: git pull
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "No .env yet: cp .env.production.example .env and fill it in"; exit 1; }

echo "== Building"
docker compose build api tools
echo "== Database"
docker compose up -d --wait db
bash scripts/backup.sh
docker compose run --rm -T tools
echo "== Starting"
docker compose up -d --wait --remove-orphans
docker compose ps
