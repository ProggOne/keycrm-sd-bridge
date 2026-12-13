#!/bin/bash
set -e
echo "=== keycrm block in sinomarket.com.ua ==="
grep -n -A15 "keycrm-sd-bridge" /etc/nginx/sites-enabled/sinomarket.com.ua || echo "(none)"
echo "=== sites-enabled ==="
ls -la /etc/nginx/sites-enabled/ | grep -E 'keycrm|bridge|sinomarket.com'
echo "=== pm2 keycrm ==="
pm2 status keycrm-sd-bridge | tail -5
echo "=== health ==="
curl -sS -o /dev/null -w "subdomain=%{http_code}\n" https://keycrm-sd-bridge.sinomarket.com.ua/health || true
curl -sS -o /dev/null -w "path=%{http_code}\n" https://sinomarket.com.ua/keycrm-sd-bridge/health || true
curl -sS -o /dev/null -w "main_home=%{http_code}\n" https://sinomarket.com.ua/ || true
echo "=== recent sinomarket nginx errors ==="
grep "sinomarket.com.ua" /var/log/nginx/error.log | tail -15 || true
