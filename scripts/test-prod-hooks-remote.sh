#!/bin/bash
set -eu
cd /var/www/sirencall-bridge
SEC=$(grep '^WEBHOOK_SECRET=' .env | cut -d= -f2- | tr -d '\r\n')

echo '=== health ==='
curl -sS http://127.0.0.1:8787/health
echo

echo '=== SD bad secret (expect 401) ==='
code=$(curl -sS -o /tmp/sd-bad.json -w '%{http_code}' -X POST \
  "http://127.0.0.1:8787/hooks/salesdrive?secret=bad" \
  -H 'Content-Type: application/json' -d '{"id":999}')
echo "HTTP $code $(cat /tmp/sd-bad.json)"

echo '=== SD good secret dummy (expect 200) ==='
code=$(curl -sS -o /tmp/sd-ok.json -w '%{http_code}' -X POST \
  "http://127.0.0.1:8787/hooks/salesdrive?secret=${SEC}" \
  -H 'Content-Type: application/json' -d '{"id":999999,"statusName":"test"}')
echo "HTTP $code $(cat /tmp/sd-ok.json)"

echo '=== KeyCRM sparse hook (latest link card if any) ==='
CARD=$(node -e "
const { DatabaseSync } = require('node:sqlite');
const d = new DatabaseSync('data/bridge.db');
const row = d.prepare('SELECT keycrm_pipeline_card_id FROM links WHERE keycrm_pipeline_card_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1').get();
console.log(row?.keycrm_pipeline_card_id || '');
")
if [ -z "$CARD" ]; then
  echo 'no links yet — run KeyCRM trigger manually'
else
  code=$(curl -sS -o /tmp/kc.json -w '%{http_code}' -X POST http://127.0.0.1:8787/hooks/keycrm \
    -H 'Content-Type: application/json' \
    -d "{\"event\":\"lead.change_lead_status\",\"context\":{\"id\":${CARD},\"status_id\":1}}")
  echo "card $CARD HTTP $code $(cat /tmp/kc.json)"
fi

echo '=== recent events ==='
node -e "
const { DatabaseSync } = require('node:sqlite');
const d = new DatabaseSync('data/bridge.db');
for (const r of d.prepare('SELECT created_at, direction, operation, result, detail FROM events ORDER BY id DESC LIMIT 8').all())
  console.log(r.created_at, r.direction, r.operation, r.result, (r.detail||'').slice(0,80));
"