import { DatabaseSync } from 'node:sqlite';

const API = process.env.KEYCRM_BASE_URL || 'https://openapi.keycrm.app/v1';
const db = new DatabaseSync(process.env.BRIDGE_DB || '/var/www/keycrm-sd-bridge/data/bridge.db');
const KEY = db.prepare('SELECT keycrm_api_key FROM accounts WHERE id = 1').get().keycrm_api_key;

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
  console.log(method, path, res.status, text.slice(0, 400));
  if (!res.ok) throw new Error(text.slice(0, 500));
  return json;
}

const p = await kc('GET', '/products/4');
console.log('before', {
  id: p.id,
  sku: p.sku,
  price: p.price,
  min_price: p.min_price,
  has_offers: p.has_offers,
});

await kc('PUT', '/products/4', {
  sku: 'AS-G2-004',
  name: 'Комплект AUTOSTAR LITE Gen.2',
  price: 31400,
});

try {
  await kc('PUT', '/offers', {
    offers: [{ id: 4, sku: 'AS-G2-004', price: 31400, is_archived: false }],
  });
} catch (e) {
  console.error('unarchive via /offers failed:', e.message);
  try {
    await kc('POST', '/products/4/offers', {
      offers: [{ sku: 'AS-G2-004', price: 31400 }],
    });
  } catch (e2) {
    console.error('create offer failed:', e2.message);
  }
}

const offers = await kc('GET', '/offers?limit=50&filter[product_id]=4');
console.log(
  'offers',
  (offers.data || []).map((o) => ({
    id: o.id,
    sku: o.sku,
    price: o.price,
    arch: o.is_archived,
  })),
);
const p2 = await kc('GET', '/products/4');
console.log('after', {
  id: p2.id,
  sku: p2.sku,
  price: p2.price,
  min_price: p2.min_price,
  has_offers: p2.has_offers,
});
