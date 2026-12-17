from pathlib import Path

p = Path("/etc/nginx/sites-enabled/sinomarket.com.ua")
text = p.read_text()
start = text.find("    # sirencall-bridge")
end = text.find("    location / {")
if start == -1 or end == -1 or start > end:
    raise SystemExit(f"bad markers start={start} end={end}")

block = """    # sirencall-bridge (SirenCall / KeyCRM↔SalesDrive)
    location /sirencall-bridge/ {
        proxy_pass http://127.0.0.1:8787/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
    }

"""
p.write_text(text[:start] + block + text[end:])
print("fixed ok")
