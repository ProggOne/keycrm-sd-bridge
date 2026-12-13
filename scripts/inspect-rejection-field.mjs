import 'dotenv/config';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';

const r = await fetch(`${base}/api/order/list/?formId=${formId}&page=1&limit=50`, {
  headers: { 'X-Api-Key': key, Accept: 'application/json' },
});
const j = await r.json();
const ids = (j.data || []).map((o) => o.id);
console.log('recent ids', ids.slice(0, 15));
const hit = (j.data || []).find((o) => String(o.id) === '581985');
console.log('581985 in page1?', !!hit, hit && { statusId: hit.statusId, rejectionReason: hit.rejectionReason });

// Set reason via update + note, then dump raw keys around reject
await fetch(`${base}/api/order/update/`, {
  method: 'POST',
  headers: {
    'X-Api-Key': key,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    id: 581985,
    data: { statusId: 605, rejectionReason: 1593 },
  }),
});
await fetch(`${base}/api/order/note/`, {
  method: 'POST',
  headers: {
    'X-Api-Key': key,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    orderId: 581985,
    note: '[KeyCRM] причина відмови: Помилкове замовлення',
  }),
});

const r2 = await fetch(`${base}/api/order/list/?formId=${formId}&page=1&limit=50`, {
  headers: { 'X-Api-Key': key, Accept: 'application/json' },
});
const j2 = await r2.json();
const o = (j2.data || []).find((x) => String(x.id) === '581985');
console.log('after fix', o ? { id: o.id, statusId: o.statusId, rejectionReason: o.rejectionReason } : 'missing');
