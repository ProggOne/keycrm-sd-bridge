import 'dotenv/config';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const id = 584124;

async function upd(label, data) {
  const r = await fetch(`${base}/api/order/update/`, {
    method: 'POST',
    headers: {
      'X-Api-Key': key,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ id, data }),
  });
  const text = await r.text();
  console.log(label, r.status, text.slice(0, 300));
}

async function read() {
  const formId = process.env.SALESDRIVE_FORM_ID || '17';
  for (let page = 1; page <= 8; page++) {
    const r = await fetch(
      `${base}/api/order/list/?formId=${encodeURIComponent(formId)}&page=${page}&limit=100`,
      { headers: { 'X-Api-Key': key, Accept: 'application/json' } },
    );
    const j = await r.json();
    const hit = (j.data || []).find((o) => String(o.id) === String(id));
    if (hit) {
      console.log('read', {
        statusId: hit.statusId,
        rejectionReason: hit.rejectionReason,
        rawKeys: Object.entries(hit).filter(([k, v]) => v != null && /reject|reason|status|comment/i.test(k)),
      });
      return hit;
    }
  }
  console.log('not found');
  return null;
}

// Try numeric reason with status
await upd('num+status', { statusId: 588, rejectionReason: 1617 });
await read();

await upd('string param', { statusId: 588, rejectionReason: 'id_1617' });
await read();

await upd('array', { statusId: 588, rejectionReason: [1617] });
await read();

// Try with Нелід status which we know needed reason historically
await upd('nelid+reason', { statusId: 605, rejectionReason: 1617 });
await read();
// restore Відмова
await upd('restore vidmova', { statusId: 588, rejectionReason: 1617 });
await read();
