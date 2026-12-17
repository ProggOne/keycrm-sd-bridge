#!/bin/bash
set -e
cd /var/www/sirencall-bridge
cp /tmp/sync.ts src/services/sync.ts
cp /tmp/db.ts src/db.ts
cp /tmp/mapping.ts src/services/mapping.ts
pm2 restart sirencall-bridge --update-env
sleep 2
node --import tsx scripts/hole-hunt.mjs