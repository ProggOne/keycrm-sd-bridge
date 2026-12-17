import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';

const phone = '0669325740';
const db = new DatabaseSync('/var/www/sirencall-bridge/data/bridge.db');

console.log(
  'recent pipeline/order ok',
  db
    .prepare(
      `select created_at, entity, entity_id, operation, result, detail
       from sync_events
       where direction='keycrm→salesdrive' and created_at >= '2026-12-10'
       order by id desc limit 40`,
    )
    .all(),
);

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';

const r = await fetch(
  `${base}/api/order/list/?formId=${encodeURIComponent(formId)}&page=1&limit=50`,
  { headers: { 'X-Api-Key': key, Accept: 'application/json' } },
);
const j = await r.json();
const hit =
  (j.data || []).find((o) => String(o.phone || '').includes('066932') || String(o.phone || '').includes(phone)) ||
  (j.data || []).find(
    (o) =>
      String(o.fName || '').includes('Станіслав') ||
      String(o.lName || '').includes('Іршенко') ||
      String(o.lName || '').includes('Иршенко'),
  );

if (!hit) {
  console.log('not in first page; sample phones', (j.data || []).slice(0, 5).map((o) => ({ id: o.id, phone: o.phone, statusId: o.statusId, rejectionReason: o.rejectionReason, fName: o.fName, lName: o.lName })));
} else {
  console.log('hit', {
    id: hit.id,
    statusId: hit.statusId,
    rejectionReason: hit.rejectionReason,
    fName: hit.fName,
    lName: hit.lName,
    phone: hit.phone,
  });
}

// Resolve status/reason names from meta
const fields = j?.meta?.fields || {};
const statuses = new Map((fields.statusId?.options || []).map((o) => [o.value, o.text]));
const reasons = new Map((fields.rejectionReason?.options || []).map((o) => [o.value, o.text]));
if (hit) {
  console.log('status name', statuses.get(hit.statusId));
  console.log('reason name', hit.rejectionReason != null ? reasons.get(Number(hit.rejectionReason)) : null);
}

console.log(
  'maps with Відмова',
  db
    .prepare(
      `select keycrm_status, salesdrive_status, salesdrive_reason from status_map_pipeline where salesdrive_status like '%Відмова%'
       union all
       select keycrm_status, salesdrive_status, salesdrive_reason from status_map_order where salesdrive_status like '%Відмова%'`,
    )
    .all(),
);
