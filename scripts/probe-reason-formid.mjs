import 'dotenv/config';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';
const id = 584124;

async function get() {
  const r = await fetch(
    `${base}/api/order/list/?formId=${encodeURIComponent(formId)}&page=1&limit=1&filter[id]=${id}`,
    { headers: { 'X-Api-Key': key, Accept: 'application/json' } },
  );
  const j = await r.json();
  const o = (j.data || [])[0];
  console.log('get', {
    id: o?.id,
    statusId: o?.statusId,
    rejectionReason: o?.rejectionReason,
    hasKey: o && 'rejectionReason' in o,
  });
  return o;
}

async function upd(label, body) {
  const r = await fetch(`${base}/api/order/update/`, {
    method: 'POST',
    headers: {
      'X-Api-Key': key,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  console.log(label, r.status, (await r.text()).slice(0, 200));
}

await get();
await upd('with formId', {
  id,
  formId: Number(formId),
  data: { statusId: 588, rejectionReason: 1617 },
});
await get();

await upd('top-level reason', {
  id,
  formId: Number(formId),
  statusId: 588,
  rejectionReason: 1617,
});
await get();

// note visibility
await fetch(`${base}/api/order/note/`, {
  method: 'POST',
  headers: {
    'X-Api-Key': key,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    orderId: id,
    note: '[KeyCRM] відмова: ВІДМОВА ВІД ОТРИМАННЯ → ВІДМОВА: Передумав',
  }),
});
console.log('note added');
