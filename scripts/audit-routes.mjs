/**
 * Exhaustive public route probe for sirencall-bridge.
 * Run on prod: node --import tsx scripts/audit-routes.mjs
 */
import { initDb, getDb } from '../src/db.ts';

const BASE = process.env.BRIDGE_PUBLIC_URL || 'https://sirencall-bridge.sinomarket.com.ua';
const LOCAL = process.env.BRIDGE_LOCAL_URL || 'http://127.0.0.1:8787';

initDb();
const a = getDb().prepare('SELECT id, webhook_secret FROM accounts WHERE id=1').get();
const secret = a?.webhook_secret || '';
const bad = 'definitely-wrong-secret';

const results = [];

async function hit(label, method, url, body, expect) {
  const started = Date.now();
  let status = 0;
  let detail = '';
  try {
    const r = await fetch(url, {
      method,
      headers: body != null ? { 'Content-Type': 'application/json' } : undefined,
      body: body != null ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
    status = r.status;
    const text = await r.text();
    detail = text.slice(0, 180).replace(/\s+/g, ' ');
  } catch (e) {
    detail = String(e.message || e);
  }
  const ok =
    expect == null
      ? true
      : typeof expect === 'number'
        ? status === expect
        : Array.isArray(expect)
          ? expect.includes(status)
          : expect(status, detail);
  results.push({ label, method, url: url.replace(secret, '***'), status, ok, ms: Date.now() - started, detail });
  console.log(ok ? 'PASS' : 'FAIL', method, status, label, detail.slice(0, 100));
}

const empty = {};
const kcBody = { event: 'lead.change_lead_status', context: { id: 0 } };
const sdBody = { id: 0, statusName: 'Новий' };

console.log('=== PUBLIC / LOCAL probes ===');
for (const origin of [LOCAL, BASE]) {
  const tag = origin.includes('127.0.0.1') ? 'local' : 'public';

  await hit(`${tag} GET /health`, 'GET', `${origin}/health`, null, 200);
  await hit(`${tag} GET /favicon.svg`, 'GET', `${origin}/favicon.svg`, null, 200);

  // KeyCRM hooks
  await hit(`${tag} POST /hooks/keycrm`, 'POST', `${origin}/hooks/keycrm`, kcBody, [200, 500]);
  await hit(`${tag} POST /hooks/keycrm/1`, 'POST', `${origin}/hooks/keycrm/1`, kcBody, [200, 500]);
  await hit(`${tag} POST /hooks/keycrm/999`, 'POST', `${origin}/hooks/keycrm/999`, kcBody, 404);
  await hit(`${tag} POST /hooks/keycrm/ (slash→tenant1)`, 'POST', `${origin}/hooks/keycrm/`, kcBody, 200);
  await hit(`${tag} GET /hooks/keycrm`, 'GET', `${origin}/hooks/keycrm`, null, [404, 405]);

  // SalesDrive hooks — legacy + tenant
  await hit(
    `${tag} POST /hooks/salesdrive?secret=OK`,
    'POST',
    `${origin}/hooks/salesdrive?secret=${encodeURIComponent(secret)}`,
    sdBody,
    [200, 422],
  );
  await hit(
    `${tag} POST /hooks/salesdrive?secret=BAD`,
    'POST',
    `${origin}/hooks/salesdrive?secret=${encodeURIComponent(bad)}`,
    sdBody,
    401,
  );
  await hit(
    `${tag} POST /hooks/salesdrive (no secret)`,
    'POST',
    `${origin}/hooks/salesdrive`,
    sdBody,
    401,
  );
  await hit(
    `${tag} POST /hooks/salesdrive/1?secret=OK`,
    'POST',
    `${origin}/hooks/salesdrive/1?secret=${encodeURIComponent(secret)}`,
    sdBody,
    [200, 422],
  );
  await hit(
    `${tag} POST /hooks/salesdrive/1?secret=BAD`,
    'POST',
    `${origin}/hooks/salesdrive/1?secret=${encodeURIComponent(bad)}`,
    sdBody,
    401,
  );
  await hit(
    `${tag} POST /hooks/salesdrive/999?secret=OK`,
    'POST',
    `${origin}/hooks/salesdrive/999?secret=${encodeURIComponent(secret)}`,
    sdBody,
    404,
  );
  await hit(
    `${tag} POST /hooks/salesdrive/ (slash→tenant1)`,
    'POST',
    `${origin}/hooks/salesdrive/?secret=${encodeURIComponent(secret)}`,
    sdBody,
    [200, 422],
  );
  await hit(`${tag} GET /hooks/salesdrive`, 'GET', `${origin}/hooks/salesdrive?secret=${encodeURIComponent(secret)}`, null, [404, 405]);

  // Common wrong paths people configure — must be clean 404, never 500
  await hit(`${tag} POST /hooks/sd`, 'POST', `${origin}/hooks/sd?secret=${encodeURIComponent(secret)}`, sdBody, 404);
  await hit(`${tag} POST /webhook/salesdrive`, 'POST', `${origin}/webhook/salesdrive?secret=${encodeURIComponent(secret)}`, sdBody, 404);
  await hit(`${tag} POST /hooks/keycrm/webhook`, 'POST', `${origin}/hooks/keycrm/webhook`, kcBody, 404);
  await hit(`${tag} POST /api/hooks/keycrm`, 'POST', `${origin}/api/hooks/keycrm`, kcBody, 404);

  // Admin entry (should redirect or 200)
  await hit(`${tag} GET /admin`, 'GET', `${origin}/admin`, null, [200, 302]);
  await hit(`${tag} GET /admin/login`, 'GET', `${origin}/admin/login`, null, 200);
}

console.log('\n=== SUMMARY ===');
const failed = results.filter((r) => !r.ok);
console.log(JSON.stringify({ pass: results.length - failed.length, fail: failed.length, failed }, null, 2));
process.exit(failed.length ? 1 : 0);
