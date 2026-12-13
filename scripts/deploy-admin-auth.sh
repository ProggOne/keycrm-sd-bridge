#!/bin/bash
set -eu
SRC=/tmp/bridge-admin-deploy
APP=/var/www/keycrm-sd-bridge

cp "$SRC/config.ts" "$APP/src/config.ts"
cp "$SRC/server.ts" "$APP/src/server.ts"
cp "$SRC/pages.ts" "$APP/src/admin/pages.ts"
cp "$SRC/session.ts" "$APP/src/admin/session.ts"
cp "$SRC/session.test.ts" "$APP/src/admin/session.test.ts"
cp "$SRC/package.json" "$APP/package.json"
cp "$SRC/.env.example" "$APP/.env.example"
cp "$SRC/README.md" "$APP/README.md"

ENV="$APP/.env"
# Migrate ADMIN_PASSWORD from ADMIN_TOKEN if missing
if ! grep -q '^ADMIN_PASSWORD=' "$ENV"; then
  TOK=$(grep '^ADMIN_TOKEN=' "$ENV" | cut -d= -f2- | tr -d '\r' || true)
  if [ -n "$TOK" ]; then
    echo "ADMIN_PASSWORD=$TOK" >> "$ENV"
  else
    echo "ADMIN_PASSWORD=PFSUTpuLSD" >> "$ENV"
  fi
fi
if ! grep -q '^SESSION_SECRET=' "$ENV"; then
  echo "SESSION_SECRET=JECwQkuKS7YjBzb3StGB8DvkYc6UB6Kv" >> "$ENV"
fi

pm2 restart keycrm-sd-bridge --update-env
sleep 2
curl -sS -o /tmp/admin-login.html -w 'login_http:%{http_code}\n' https://keycrm-sd-bridge.sinomarket.com.ua/admin/login
grep -q 'Пароль' /tmp/admin-login.html && echo 'login_page:ok' || echo 'login_page:missing'
curl -sS -o /dev/null -w 'maps_nologin:%{http_code}\n' https://keycrm-sd-bridge.sinomarket.com.ua/admin/maps
echo done
