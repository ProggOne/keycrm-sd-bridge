import 'dotenv/config';

const sdKey = process.env.SALESDRIVE_API_KEY;
const base = (process.env.SALESDRIVE_BASE_URL || '').replace(/\/$/, '');

const r = await fetch(`${base}/api/order/note/`, {
  method: 'POST',
  headers: {
    'X-Api-Key': sdKey,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
  body: JSON.stringify({
    orderId: 580282,
    note: '[KeyCRM] test note from bridge — can delete',
  }),
});
const t = await r.text();
console.log(r.status, t.slice(0, 300));
