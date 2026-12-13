/**
 * One live check: KC order cancel → SD «Скасоване замовлення».
 * Uses a single existing linked order if possible; else one confirm then cancel.
 * Cleanup: cancel SD + mark KC canceled; do not spam leads.
 */
import 'dotenv/config';
import { createPipelineCard } from '../src/clients/keycrm.ts';
import * as keycrm from '../src/clients/keycrm.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import { getDb, getSetting, initDb } from '../src/db.ts';
import { refreshKeycrmStatusIds, resolvePipelineStatusId } from '../src/services/status-catalog.ts';

const base = process.env.BRIDGE_PUBLIC_URL || 'https://keycrm-sd-bridge.sinomarket.com.ua';
const secret = process.env.WEBHOOK_SECRET || '';

initDb();
await refreshKeycrmStatusIds();

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function sdHook(body) {
  const r = await fetch(`${base}/hooks/salesdrive?secret=${encodeURIComponent(secret)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
}

async function kcHook(body) {
  const r = await fetch(`${base}/hooks/keycrm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
}

const stamp = Date.now();
const pipeId = Number(getSetting('keycrm_pipeline_id', '0'));
const statusNew = resolvePipelineStatusId('Нові задачі');
const statusReject = resolvePipelineStatusId('Не цільовий');

const card = await createPipelineCard({
  title: `CancelCheck ${stamp}`,
  pipeline_id: pipeId,
  status_id: statusNew,
  contact: { full_name: 'Cancel Check', phone: '380661119900' },
  products: [{ name: 'Зарядна станція AUTOSTAR NRJ AUTO', price: 21000, quantity: 1 }],
});
const cardId = card.id;
console.log('card', cardId);

await kcHook({
  event: 'lead.change_lead_status',
  context: { id: cardId, status_id: statusNew, pipeline_id: pipeId },
});
await sleep(1500);

let link = getDb()
  .prepare('SELECT * FROM links WHERE keycrm_pipeline_card_id = ?')
  .get(String(cardId));
const sdId = link?.salesdrive_request_id;
console.log('sd', sdId);
if (!sdId) {
  console.error('FAIL no SD link');
  process.exit(1);
}

const conf = await sdHook({
  id: sdId,
  statusName: getSetting('confirm_sd_status', 'Підтверджено'),
  data: {
    id: Number(sdId),
    phone: '380661119900',
    fName: 'Cancel Check',
    products: [
      {
        name: 'Зарядна станція AUTOSTAR NRJ AUTO',
        sku: 'CLIENT-110-000001',
        costPerItem: 21000,
        amount: 1,
      },
    ],
  },
});
console.log('confirm', conf);
await sleep(1500);
link = getDb().prepare('SELECT * FROM links WHERE salesdrive_request_id = ?').get(String(sdId));
const orderId = link?.keycrm_order_id;
console.log('order', orderId);
if (!orderId) {
  console.error('FAIL no order');
  process.exit(1);
}

await keycrm.updateOrder(orderId, { status_id: 19 });
const cancelHook = await kcHook({
  event: 'order.change_order_status',
  context: { id: Number(orderId), status_id: 19 },
  order_id: orderId,
  status_name: 'canceled',
});
console.log('cancel hook', cancelHook);
await sleep(2000);

const ev = getDb()
  .prepare(
    `SELECT * FROM sync_events WHERE entity_id = ? AND direction = 'keycrm→salesdrive' ORDER BY id DESC LIMIT 3`,
  )
  .all(String(orderId));
console.log('events', ev);

const ok =
  cancelHook.ok &&
  /Скасоване замовлення/i.test(String(cancelHook.detail || '')) &&
  ev.some((e) => e.result === 'ok' && /Скасоване|reject/i.test(`${e.detail} ${e.operation}`));

// cleanup
try {
  if (statusReject != null) {
    await keycrm.updatePipelineCard(cardId, {
      status_id: statusReject,
      title: `[TEST REMOVED] CancelCheck ${stamp}`,
    });
  }
  await salesdrive.updateRequest(sdId, { status: 'Скасоване замовлення' });
  await keycrm.updateOrder(orderId, { status_id: 19 });
  getDb().prepare('DELETE FROM links WHERE salesdrive_request_id = ?').run(String(sdId));
} catch (e) {
  console.warn('cleanup', e);
}

if (!ok) {
  console.error('FAIL cancel sync');
  process.exit(1);
}
console.log('PASS order cancel → SD');
