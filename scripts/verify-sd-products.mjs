import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = Number(process.env.SALESDRIVE_FORM_ID || '17');

const db = new DatabaseSync('data/bridge.db');
const stats = db
  .prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN salesdrive_synced_at IS NOT NULL THEN 1 ELSE 0 END) AS synced
     FROM products`,
  )
  .get();
const sample = db
  .prepare(
    `SELECT internal_sku, name, price, salesdrive_synced_at FROM products ORDER BY id LIMIT 5`,
  )
  .all();
const events = db
  .prepare(
    `SELECT operation, result, detail FROM sync_events WHERE entity = 'products' ORDER BY id DESC LIMIT 5`,
  )
  .all();
const flag = db.prepare(`SELECT value FROM settings WHERE key = 'publish_products_to_sd'`).get();

console.log(JSON.stringify({ stats, flag, sample, events }, null, 2));

// Idempotent re-upsert of one known SKU — proves catalog accepts CLIENT-* id.
const one = sample[0];
if (one) {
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
          costPerItem: one.price != null ? Number(one.price) : 0,
        },
      ],
    }),
  });
  console.log('spot-check', r.status, (await r.text()).slice(0, 300));
}
