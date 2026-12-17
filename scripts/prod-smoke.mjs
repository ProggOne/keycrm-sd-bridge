/**
 * Production smoke: health, admin login, HTTPS hooks, live e2e confirm, cleanup.
 */
import 'dotenv/config';
import { createPipelineCard } from '../src/clients/keycrm.ts';
import * as keycrm from '../src/clients/keycrm.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import { getDb, getSetting, initDb } from '../src/db.ts';
import {
  refreshKeycrmStatusIds,
  resolvePipelineStatusId,
  resolvePipelineStatusNameById,
} from '../src/services/status-catalog.ts';

const base = 'https://sirencall-bridge.sinomarket.com.ua';
const results = [];

function ok(name, pass, detail = '') {
  results.push({ name, pass: !!pass, detail });
  console.log(pass ? 'PASS' : 'FAIL', name, detail || '');
}

initDb();
await refreshKeycrmStatusIds();

// 1 health
{
  const r = await fetch(`${base}/health`);
  const j = await r.json();
  ok('health', r.ok && j.ok === true && j.dryRun === false, JSON.stringify(j));
}

// 2 admin login + maps
{
  const pass = process.env.ADMIN_PASSWORD || process.env.ADMIN_TOKEN || '';
  const login = await fetch(`${base}/admin/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: pass }),
  });
  const setCookie = login.headers.getSetCookie?.() || [];
  const cookieHeader =
    setCookie.map((c) => c.split(';')[0]).join('; ') ||
    String(login.headers.get('set-cookie') || '')
      .split(',')
      .map((c) => c.split(';')[0].trim())
      .filter(Boolean)
      .join('; ');
  ok('admin login redirect', login.status === 302 || login.status === 303, `status=${login.status}`);
  ok('admin session cookie', /bridge_admin=/.test(cookieHeader), cookieHeader.slice(0, 40));

  const maps = await fetch(`${base}/admin/maps`, { headers: { Cookie: cookieHeader } });
  const html = await maps.text();
  ok('admin maps', maps.ok && html.includes('Статуси воронки'), `status=${maps.status}`);

  const bare = await fetch(`${base}/admin/maps`, { redirect: 'manual' });
  ok('admin maps requires auth', bare.status === 302 || bare.status === 303, `status=${bare.status}`);
}

// 3 SD webhook secret
{
  const bad = await fetch(`${base}/hooks/salesdrive?secret=bad`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 1, statusName: 'x' }),
  });
  ok('sd bad secret → 401', bad.status === 401);

  const good = await fetch(
    `${base}/hooks/salesdrive?secret=${encodeURIComponent(process.env.WEBHOOK_SECRET || '')}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 999998, statusName: 'test' }),
    },
  );
  const gj = await good.json();
  ok('sd good secret → 200', good.status === 200 && gj.ok === true, gj.detail);
}

// 4 live HTTPS: KC create → hook → SD; SD think → KC; SD confirm → order; cleanup
const stamp = Date.now();
const pipeId = Number(getSetting('keycrm_pipeline_id', '0'));
const statusNew = resolvePipelineStatusId('Нові задачі');
const statusThink = resolvePipelineStatusId('Думає');
const statusReject = resolvePipelineStatusId('Не цільовий');
let cardId = null;
let sdId = null;
let orderId = null;

try {
  const card = await createPipelineCard({
    title: `Smoke ${stamp}`,
    pipeline_id: pipeId,
    status_id: statusNew,
    contact: { full_name: 'Smoke AutoTest', phone: '380661117700' },
    products: [{ name: 'Зарядна станція AUTOSTAR NRJ AUTO', price: 21000, quantity: 1 }],
  });
  cardId = card.id;
  ok('create KC card', !!cardId, String(cardId));

  const kcHook = await fetch(`${base}/hooks/keycrm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      event: 'lead.change_lead_status',
      context: { id: cardId, status_id: statusNew, pipeline_id: pipeId },
    }),
  });
  const kcBody = await kcHook.json();
  ok('HTTPS keycrm hook', kcHook.ok && kcBody.ok, kcBody.detail);

  await new Promise((r) => setTimeout(r, 1500));
  const link = getDb()
    .prepare('SELECT * FROM links WHERE keycrm_pipeline_card_id = ?')
    .get(String(cardId));
  sdId = link?.salesdrive_request_id || null;
  ok('link SD created', !!sdId, String(sdId));

  if (sdId) {
    const sdThink = await fetch(
      `${base}/hooks/salesdrive?secret=${encodeURIComponent(process.env.WEBHOOK_SECRET || '')}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: sdId,
          statusName: 'В роботі 📞 (Особисті передзвони)',
        }),
      },
    );
    const thinkBody = await sdThink.json();
    ok('HTTPS sd→kc think', sdThink.ok && thinkBody.ok, thinkBody.detail);

    await new Promise((r) => setTimeout(r, 2500));
    const kcCard = await keycrm.getPipelineCard(cardId);
    const name = resolvePipelineStatusNameById(kcCard.status_id) || '';
    ok('KC card → Думає', /дума/i.test(name) || kcCard.status_id === statusThink, `${kcCard.status_id} ${name}`);

    // confirm via handler path (needs full SD fields — use internal confirm through e2e style)
    const confirm = await fetch(
      `${base}/hooks/salesdrive?secret=${encodeURIComponent(process.env.WEBHOOK_SECRET || '')}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: sdId,
          statusName: getSetting('confirm_sd_status', 'Підтверджено'),
          data: {
            id: Number(sdId) || sdId,
            phone: '380661117700',
            fName: 'Smoke AutoTest',
            shipping_method: 'nova_poshta',
            city: 'Київ',
            products: [
              {
                name: 'Зарядна станція AUTOSTAR NRJ AUTO',
                sku: 'CLIENT-110-000001',
                costPerItem: 21000,
                amount: 1,
              },
            ],
          },
        }),
      },
    );
    const confBody = await confirm.json();
    ok('HTTPS sd confirm→order', confirm.ok && confBody.ok, confBody.detail);

    await new Promise((r) => setTimeout(r, 1500));
    const link2 = getDb()
      .prepare('SELECT * FROM links WHERE keycrm_pipeline_card_id = ?')
      .get(String(cardId));
    orderId = link2?.keycrm_order_id || null;
    ok('KC order linked', !!orderId, String(orderId));
  }
} catch (e) {
  ok('live e2e exception', false, String(e));
}

// cleanup
try {
  if (cardId && statusReject != null) {
    await keycrm.updatePipelineCard(cardId, {
      status_id: statusReject,
      title: `[TEST REMOVED] Smoke ${stamp}`,
    });
    ok('cleanup KC card', true, String(cardId));
  }
  if (sdId) {
    await salesdrive.updateRequest(sdId, { status: 'Скасоване замовлення' });
    ok('cleanup SD request', true, String(sdId));
  }
  if (orderId) {
    await keycrm.updateOrder(orderId, { status_id: 19 });
    ok('cleanup KC order canceled', true, String(orderId));
  }
  if (sdId) {
    getDb().prepare('DELETE FROM links WHERE salesdrive_request_id = ?').run(String(sdId));
    getDb()
      .prepare(`DELETE FROM sync_events WHERE entity_id IN (?, ?) OR detail LIKE ? OR detail LIKE ?`)
      .run(String(cardId), String(sdId), `%${cardId}%`, `%${sdId}%`);
    ok('cleanup local link/events', true);
  }
} catch (e) {
  ok('cleanup', false, String(e));
}

const failed = results.filter((r) => !r.pass);
console.log('\n=== SUMMARY ===');
console.log(`pass ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  for (const f of failed) console.log(' -', f.name, f.detail);
  process.exit(1);
}
console.log('OK smoke');
