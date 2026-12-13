#!/bin/bash
set -e
cd /var/www/keycrm-sd-bridge
pm2 restart keycrm-sd-bridge --update-env
sleep 2
node --import tsx scripts/audit-routes.mjs