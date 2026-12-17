import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.env.BRIDGE_DB || '/var/www/sirencall-bridge/data/bridge.db');
const a = db.prepare('SELECT * FROM accounts WHERE id = 1').get();
const base = String(a.salesdrive_base_url).replace(/\/$/, '');
const key = a.salesdrive_api_key;
const formId = Number(a.salesdrive_form_id) || a.salesdrive_form_id;
const sample = db
  .prepare(
    `SELECT internal_sku, original_sku, name, price FROM products
     WHERE tenant_id=1 AND original_sku LIKE 'AS-%-V1' LIMIT 1`,
  )
  .get();
console.log('sample', sample);

async function hit(path, body) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'X-Api-Key': key,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  console.log('POST', path, res.status, (await res.text()).slice(0, 500));
}

async function get(path) {
  const res = await fetch(`${base}${path}`, {
    headers: { 'X-Api-Key': key, Accept: 'application/json' },
  });
  console.log('GET', path, res.status, (await res.text()).slice(0, 500));
}

await hit('/product-handler/', {
  action: 'update',
  formId,
  product: [
    {
      id: sample.internal_sku,
      sku: sample.original_sku,
      name: sample.name,
      costPerItem: Number(sample.price),
    },
  ],
});

await get(`/api/product/?formId=${formId}`);
await get(`/api/products/?formId=${formId}`);
await hit('/api/product/list/', { formId });
await hit('/api/product/', { formId, action: 'list' });
await hit('/product-handler/', { action: 'get', formId, product: { id: sample.internal_sku } });
await hit('/product-handler/', {
  action: 'get',
  formId,
  product: sample.internal_sku,
});
