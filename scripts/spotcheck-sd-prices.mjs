import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = Number(process.env.SALESDRIVE_FORM_ID || '17');

const db = new DatabaseSync('data/bridge.db');
const rows = db
  .prepare(
    `SELECT internal_sku, name, price FROM products
     WHERE internal_sku IN ('CLIENT-110-000069','CLIENT-110-000001','CLIENT-110-000003','CLIENT-110-000064')
     ORDER BY internal_sku`,
  )
  .all();
console.log('local', rows);

// Re-upsert one known SKU with its catalog price — confirms SD accepts costPerItem.
const one = rows.find((r) => r.internal_sku === 'CLIENT-110-000069') || rows[0];
const r = await fetch(`${base}/product-handler/`, {
  method: 'POST',
  headers: {
    'X-Api-Key': key,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    action: 'update',
    formId,
    product: [
      {
        id: one.internal_sku,
        sku: one.internal_sku,
        name: one.name,
        costPerItem: Number(one.price) || 0,
      },
    ],
  }),
});
console.log('sd upsert', r.status, (await r.text()).slice(0, 400));
