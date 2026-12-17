#!/bin/bash
curl -sS -w "\nhttp:%{http_code}\n" -X POST https://sirencall-bridge.sinomarket.com.ua/hooks/keycrm \
  -H 'Content-Type: application/json' \
  -d '{"event":"lead.change_lead_status","context":{"id":1,"status_id":1}}'
