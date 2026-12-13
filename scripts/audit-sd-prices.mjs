import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';
const db = new DatabaseSync('data/bridge.db');

const local = db
  .prepare(`SELECT internal_sku, name, price FROM products ORDER BY internal_sku`)
  .all();
const by245 = local.filter((r) => Number(r.price) === 245);
console.log('local price=245 count', by245.length);
console.log('local price=245 sample', by245.slice(0, 10));

const events = db
  .prepare(
    `SELECT id, created_at, operation, result, detail FROM sync_events
     WHERE entity = 'products' ORDER BY id DESC LIMIT 10`,
  )
  .all();
console.log('product events', events);

// Spot-check a few CLIENT skus via product-handler get if possible, else list recent
const sample = local.filter((r) => Number(r.price) > 0).slice(0, 5);
for (const p of [...by245.slice(0, 3), ...sample.slice(0, 2)]) {
  const r = await fetch(`${base}/product-handler/`, {
    method: 'POST',
    headers: {
      'X-Api-Key': key,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      action: 'get',
      formId: Number(formId),
      product: [{ id: p.internal_sku }],
    }),
  });
  const text = await r.text();
  console.log('get', p.internal_sku, r.status, text.slice(0, 400));
}
