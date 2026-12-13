/** Scan pm2 out log for Route ... not found (unique URLs). */
import fs from 'node:fs';

const paths = [
  '/root/.pm2/logs/keycrm-sd-bridge-out-33.log',
  '/root/.pm2/logs/keycrm-sd-bridge-out.log',
];
const file = paths.find((p) => fs.existsSync(p));
if (!file) {
  console.log('no log file');
  process.exit(0);
}
const text = fs.readFileSync(file, 'utf8');
const counts = new Map();
for (const m of text.matchAll(/Route (GET|POST|PUT|DELETE|PATCH):([^\s"]+)/g)) {
  const key = `${m[1]} ${m[2]}`;
  counts.set(key, (counts.get(key) || 0) + 1);
}
const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
console.log('=== Route not found (from pm2 log) ===');
for (const [k, n] of sorted.slice(0, 50)) console.log(String(n).padStart(6), k);

const urlCounts = new Map();
for (const m of text.matchAll(/"url":"([^"]+)"/g)) {
  const u = m[1].split('?')[0];
  if (!u.startsWith('/hooks') && !u.startsWith('/admin') && u !== '/health') continue;
  urlCounts.set(u, (urlCounts.get(u) || 0) + 1);
}
console.log('\n=== Observed /hooks + /admin + /health paths ===');
for (const [k, n] of [...urlCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60)) {
  console.log(String(n).padStart(6), k);
}
