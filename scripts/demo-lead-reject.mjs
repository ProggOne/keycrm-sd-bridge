import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';
const kcBase = process.env.KEYCRM_BASE_URL || 'https://openapi.keycrm.app/v1';
const kcKey = process.env.KEYCRM_API_KEY;

const db = new DatabaseSync('data/bridge.db');
const link = db
  .prepare(
    `SELECT * FROM links
     WHERE keycrm_order_id IS NULL
     ORDER BY id DESC LIMIT 1`,
  )
  .get();

if (!link) {
  console.log('NO_LINK');
  process.exit(1);
}

const cardId = link.keycrm_pipeline_card_id;
const sdId = link.salesdrive_request_id;
console.log('USING', { cardId, sdId });

async function sdGet(id) {
  const r = await fetch(`${base}/api/order/list/?formId=${formId}&page=1&limit=50`, {
    headers: { 'X-Api-Key': key, Accept: 'application/json' },
  });
  const j = await r.json();
  return (j.data || []).find((x) => String(x.id) === String(id));
}

const before = await sdGet(sdId);
console.log(
  'BEFORE',
  JSON.stringify({
    id: before?.id,
    statusId: before?.statusId,
    rejectionReason: before?.rejectionReason,
    fName: before?.primaryContact?.fName,
    phone: before?.primaryContact?.phone,
  }),
);

// Prefer real KC reject status id if present; else send status_name only.
let statusId = null;
try {
  const st = await fetch(`${kcBase}/pipelines?limit=50`, {
    headers: { Authorization: `Bearer ${kcKey}`, Accept: 'application/json' },
  });
  const pipes = await st.json();
  const pipe =
    (pipes.data || []).find((p) => /канбан/i.test(p.title || '')) || (pipes.data || [])[0];
  if (pipe) {
    const sr = await fetch(`${kcBase}/pipelines/${pipe.id}/statuses?limit=100`, {
      headers: { Authorization: `Bearer ${kcKey}`, Accept: 'application/json' },
    });
    const sj = await sr.json();
    const rej = (sj.data || []).find((s) => s.title === 'Не цільовий');
    statusId = rej?.id ?? null;
    console.log('KC_REJECT_STATUS', { pipeline: pipe.title, statusId, title: rej?.title });
  }
} catch (e) {
  console.log('KC_STATUS_LOOKUP_FAIL', String(e));
}

if (statusId != null) {
  const ur = await fetch(`${kcBase}/pipelines/cards/${cardId}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${kcKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ status_id: statusId }),
  });
  console.log('KC_CARD_UPDATE', ur.status, (await ur.text()).slice(0, 200));
}

const hook = await fetch('http://127.0.0.1:8787/hooks/keycrm', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    event: 'lead.change_lead_status',
    context: { id: Number(cardId) || cardId, ...(statusId != null ? { status_id: statusId } : {}) },
    status_name: 'Не цільовий',
  }),
});
const hookText = await hook.text();
console.log('HOOK', hook.status, hookText);

await new Promise((r) => setTimeout(r, 1500));
const after = await sdGet(sdId);
console.log(
  'AFTER',
  JSON.stringify({
    id: after?.id,
    statusId: after?.statusId,
    rejectionReason: after?.rejectionReason,
    fName: after?.primaryContact?.fName,
    phone: after?.primaryContact?.phone,
  }),
);

const events = db
  .prepare(
    `SELECT id, created_at, operation, result, detail
     FROM sync_events
     WHERE entity_id IN (?, ?) OR detail LIKE ?
     ORDER BY id DESC LIMIT 6`,
  )
  .all(String(cardId), String(sdId), `%${sdId}%`);
console.log('EVENTS', JSON.stringify(events, null, 2));

console.log('');
console.log('=== ДЛЯ ОЛЕНИ ===');
console.log(`KeyCRM картка: ${cardId}`);
console.log(`SalesDrive заявка: ${sdId}`);
console.log('Очікуваний статус SD: Невідповідальне скасування (Нелід) [statusId=605]');
console.log('Причина: Помилкове замовлення (з «Не цільовий»)');
console.log('У комунікаціях SD має бути нотатка: [KeyCRM] відхилено: Не цільовий → Помилкове замовлення');
console.log(`Відкрий SD заявку #${sdId} і перевір статус + нотатку.`);
