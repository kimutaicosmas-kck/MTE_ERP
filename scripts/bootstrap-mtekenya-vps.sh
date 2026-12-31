#!/bin/bash
# Run on the VPS as root: bash scripts/bootstrap-mtekenya-vps.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v docker >/dev/null 2>&1; then
  echo "Install Docker first (see DEPLOY_MTEKENYA.md §3)."
  exit 1
fi

if [[ ! -f .env.production ]]; then
  echo "Create .env.production from .env.production.example and set secrets."
  exit 1
fi

docker compose -p mte-prod \
  -f docker-compose.yml \
  -f docker-compose.production.yml \
  --env-file .env.production \
  up -d --build

echo ""
echo "Done. When DNS points here, open https://mtekenya.co.ke"
echo "Health: docker exec mte-prod-web wget -qO- http://127.0.0.1/api/health"