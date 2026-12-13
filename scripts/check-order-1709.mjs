import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('/var/www/keycrm-sd-bridge/data/bridge.db');
const link = db
  .prepare(
    `select * from links where keycrm_order_id = ? or keycrm_order_id = ?`,
  )
  .get('1709', 1709);
console.log('link', link);

const rejectMaps = db
  .prepare(`select * from reject_reason_order order by id`)
  .all();
console.log('reject_reason_order', rejectMaps);

const ev = db
  .prepare(
    `select * from sync_events where entity_id='1709' order by id desc limit 10`,
  )
  .all();
console.log('events', ev);

const sdId = link?.salesdrive_request_id;
if (!sdId) process.exit(0);

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';

// Search a few pages for this id
let found = null;
for (let page = 1; page <= 10 && !found; page++) {
  const r = await fetch(
    `${base}/api/order/list/?formId=${encodeURIComponent(formId)}&page=${page}&limit=100`,
    { headers: { 'X-Api-Key': key, Accept: 'application/json' } },
  );
  const j = await r.json();
  found = (j.data || []).find((o) => String(o.id) === String(sdId));
  if (page === 1) {
    const fields = j?.meta?.fields || {};
    globalThis._statuses = new Map((fields.statusId?.options || []).map((o) => [o.value, o.text]));
    globalThis._reasons = new Map(
      (fields.rejectionReason?.options || []).map((o) => [o.value, o.text]),
    );
  }
  if (!(j.data || []).length) break;
}

console.log('sd order', found && {
  id: found.id,
  statusId: found.statusId,
  status: globalThis._statuses.get(found.statusId),
  rejectionReason: found.rejectionReason,
  reason: found.rejectionReason != null ? globalThis._reasons.get(Number(found.rejectionReason)) : null,
  keys: Object.keys(found).filter((k) => /reject|reason|status|comment/i.test(k)),
});

// Re-send reason like sync does, then re-read (diagnostic only if --fix)
if (process.argv.includes('--fix') && sdId) {
  const body = {
    id: Number(sdId),
    data: { statusId: 604 /* will resolve */, rejectionReason: 1617 },
  };
  // resolve Відмова + ВІДМОВА: Передумав
  let statusId = null;
  let reasonId = null;
  for (const [id, name] of globalThis._statuses) {
    if (String(name).includes('Відмова') && !String(name).includes('Нелід')) statusId = id;
  }
  for (const [id, name] of globalThis._reasons) {
    if (String(name) === 'ВІДМОВА: Передумав') reasonId = id;
  }
  console.log('resolved ids', { statusId, reasonId });
  const upd = await fetch(`${base}/api/order/update/`, {
    method: 'POST',
    headers: {
      'X-Api-Key': key,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      id: Number(sdId),
      data: { statusId, rejectionReason: reasonId },
    }),
  });
  console.log('update status', upd.status, await upd.text());
}
