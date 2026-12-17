import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.env.BRIDGE_DB || '/var/www/sirencall-bridge/data/bridge.db');
const a = db.prepare('SELECT * FROM accounts WHERE id = 1').get();
const base = String(a.salesdrive_base_url).replace(/\/$/, '');
const key = a.salesdrive_api_key;
const formId = Number(a.salesdrive_form_id) || a.salesdrive_form_id;
const sample = db
  .prepare(
    `SELECT internal_sku, original_sku, name, price FROM products
     WHERE tenant_id=1 AND original_sku LIKE 'AS-%' LIMIT 3`,
  )
  .all();
console.log('sample', sample);

async function tryGet(label, body) {
  const res = await fetch(`${base}/product-handler/`, {
    method: 'POST',
    headers: {
      'X-Api-Key': key,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  console.log(label, res.status, text.slice(0, 600));
}

await tryGet('one-id', { action: 'get', formId, product: [{ id: sample[0].internal_sku }] });
await tryGet('one-sku', {
  action: 'get',
  formId,
  product: [{ id: sample[0].internal_sku, sku: sample[0].original_sku }],
});
await tryGet('two-ids', {
  action: 'get',
  formId,
  product: sample.slice(0, 2).map((s) => ({ id: s.internal_sku })),
});
await tryGet('list', { action: 'list', formId, page: 1, limit: 5 });
