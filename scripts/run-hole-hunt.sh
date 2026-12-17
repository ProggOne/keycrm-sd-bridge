#!/bin/bash
set -e
cd /var/www/sirencall-bridge
cp /tmp/hole-hunt.mjs scripts/hole-hunt.mjs
node --import tsx scripts/hole-hunt.mjs