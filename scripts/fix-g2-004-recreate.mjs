/**
 * Product #4 (Комплект AUTOSTAR LITE Gen.2) has only an archived null-sku offer;
 * PUT sku/unarchive is ignored by KeyCRM. Park it and recreate.
 */
import { DatabaseSync } from 'node:sqlite';

const API = process.env.KEYCRM_BASE_URL || 'https://openapi.keycrm.app/v1';
const db = new DatabaseSync(process.env.BRIDGE_DB || '/var/www/sirencall-bridge/data/bridge.db');
const KEY = db.prepare('SELECT keycrm_api_key FROM accounts WHERE id = 1').get().keycrm_api_key;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function kc(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${KEY}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  console.log(method, path, res.status, text.slice(0, 250));
  if (!res.ok) throw new Error(text.slice(0, 500));
  return json;
}

await kc('PUT', '/products/4', {
  name: 'ZZZ_ВИДАЛИТИ Комплект AUTOSTAR LITE Gen.2',
  sku: 'DEL-AS-G2-004',
});
await sleep(3500);

const created = await kc('POST', '/products', {
  name: 'Комплект AUTOSTAR LITE Gen.2',
  sku: 'AS-G2-004',
  price: 31400,
});
console.log('created id', created?.id || created?.data?.id || created);
await sleep(3500);

const id = created?.id || created?.data?.id;
if (id) {
  // Single retail price — no V-suffix needed, but ensure offer/sku visible.
  try {
    await kc('POST', `/products/${id}/offers`, {
      offers: [{ sku: 'AS-G2-004', price: 31400 }],
    });
  } catch (e) {
    console.error('offers optional fail', e.message);
  }
}

const p = await kc('GET', `/products/${id}`);
console.log('final product', {
  id: p.id,
  name: p.name,
  sku: p.sku,
  price: p.price,
  min_price: p.min_price,
  has_offers: p.has_offers,
});
