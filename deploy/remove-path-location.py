from pathlib import Path

p = Path("/etc/nginx/sites-enabled/sinomarket.com.ua")
text = p.read_text()
start = text.find("    # keycrm-sd-bridge")
end = text.find("    location / {")
if start == -1:
    print("block already absent")
elif end == -1 or start > end:
    raise SystemExit(f"bad markers start={start} end={end}")
else:
    p.write_text(text[:start] + text[end:])
    print("removed keycrm-sd-bridge location from sinomarket.com.ua")
