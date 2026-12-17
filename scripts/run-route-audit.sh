#!/bin/bash
set -e
cd /var/www/sirencall-bridge
pm2 restart sirencall-bridge --update-env
sleep 2
node --import tsx scripts/audit-routes.mjs