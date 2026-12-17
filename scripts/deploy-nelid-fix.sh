#!/bin/bash
set -e
cd /var/www/sirencall-bridge
cp /tmp/mapping.ts src/services/mapping.ts
cp /tmp/sync.ts src/services/sync.ts
cp /tmp/fix-nelid.mjs scripts/fix-нелід-reverse.mjs
pm2 restart sirencall-bridge --update-env
sleep 2
node --import tsx scripts/fix-нелід-reverse.mjs