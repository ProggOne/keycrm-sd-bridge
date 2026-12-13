/**
 * Create missing AS-MN-004/005/006 + split AS-MN-010 off product #26.
 * Dry-run default. --apply to write.
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const API = process.env.KEYCRM_BASE_URL || 'https://openapi.keycrm.app/v1';
const APPLY = process.argv.includes('--apply');
const priceArg =
  process.argv.find((a) => a.startsWith('--price='))?.slice(8) ||
  process.argv[process.argv.indexOf('--price') + 1] ||
  '/tmp/autostar-price-products.json';

function loadKey() {
  if (process.env.KEYCRM_API_KEY) return process.env.KEYCRM_API_KEY;
  const dbPath = process.env.BRIDGE_DB || '/var/www/keycrm-sd-bridge/data/bridge.db';
  const db = new DatabaseSync(dbPath);
  return db.prepare('SELECT keycrm_api_key FROM accounts WHERE id=1').get().keycrm_api_key;
}

const KEY = loadKey();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function kc(method, urlPath, body) {
  const res = await fetch(`${API}${urlPath}`, {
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
  if (!res.ok) throw new Error(`${method} ${urlPath} → ${res.status}: ${text.slice(0, 500)}`);
  return json;
}

function distinctTiers(prices) {
  const raw = [
    { tag: 'V1', label: 'Роздріб', price: prices.retail },
    { tag: 'V2', label: 'ЗСУ', price: prices.zsu },
    { tag: 'V3', label: 'Дилер', price: prices.dealer },
  ].filter((t) => t.price != null);
  const seen = new Set();
  const out = [];
  for (const t of raw) {
    if (seen.has(t.price)) continue;
    seen.add(t.price);
    out.push(t);
  }
  return out;
}

function offersFrom(item) {
  return distinctTiers(item.prices).map((t) => ({
    sku: `${item.sku}-${t.tag}`,
    price: t.price,
    properties: [{ name: 'Тариф', value: `${t.tag} (${t.label})` }],
  }));
}

async function listOffers(productId) {
  try {
    const res = await kc('GET', `/offers?limit=50&filter[product_id]=${productId}`);
    return res.data || [];
  } catch {
    return [];
  }
}

const priceItems = JSON.parse(fs.readFileSync(priceArg, 'utf8'));
const want = ['AS-MN-004', 'AS-MN-005', 'AS-MN-006', 'AS-MN-010'].map((sku) => {
  const item = priceItems.find((p) => p.sku === sku);
  if (!item) throw new Error(`missing in price: ${sku}`);
  return item;
});

console.log(`mode=${APPLY ? 'APPLY' : 'DRY-RUN'}`);

// --- inspect #26 ---
const p26 = await kc('GET', '/products/26');
await sleep(3500);
const offers26 = await listOffers(26);
console.log(
  'product26',
  JSON.stringify({ id: p26.id, name: p26.name, sku: p26.sku, has_offers: p26.has_offers }),
);
console.log(
  'offers26',
  offers26.map((o) => ({ id: o.id, sku: o.sku, price: o.price })),
);

const junk = offers26.filter((o) => String(o.sku || '').startsWith('AS-MN-010'));
const keep = offers26.filter((o) => String(o.sku || '').startsWith('AS-MN-002'));

console.log('plan junk offers to neutralize', junk.map((o) => o.sku));
console.log('plan keep offers', keep.map((o) => o.sku));
for (const item of want) {
  console.log('plan create/ensure', item.sku, item.name, offersFrom(item));
}

if (!APPLY) {
  console.log('DRY-RUN only. Re-run with --apply');
  process.exit(0);
}

// 1) Neutralize junk AS-MN-010* offers on #26 (API often has no DELETE — rename + zero)
for (const o of junk) {
  try {
    await kc('PUT', '/offers', {
      offers: [
        {
          id: o.id,
          sku: `DEL-${o.sku}`,
          price: 0,
          properties: [{ name: 'Тариф', value: 'ZZZ_ВИДАЛИТИ' }],
        },
      ],
    });
    console.log('JUNK-OFFER', o.id, o.sku, '→ DEL-');
  } catch (e) {
    console.error('JUNK-OFFER FAIL', o.id, e.message || e);
  }
  await sleep(3500);
}

// Ensure #26 name/sku for MN-002
try {
  await kc('PUT', '/products/26', {
    name: 'Захисний корпус AUTOSTAR APEX Starlink Mini',
    sku: 'AS-MN-002',
  });
  console.log('FIX product 26 sku AS-MN-002');
} catch (e) {
  console.error('FIX 26 FAIL', e.message || e);
}
await sleep(3500);

// Fix remaining MN-002 offers prices from price sheet
const mn002 = priceItems.find((p) => p.sku === 'AS-MN-002');
if (mn002) {
  const desired = offersFrom(mn002);
  const current = await listOffers(26);
  await sleep(3500);
  for (const d of desired) {
    const existing = current.find((o) => String(o.sku) === d.sku);
    if (existing) {
      try {
        await kc('PUT', '/offers', {
          offers: [{ id: existing.id, sku: d.sku, price: d.price, properties: d.properties }],
        });
        console.log('OFFER-UPD 26', existing.id, d.sku, d.price);
      } catch (e) {
        console.error('OFFER-UPD FAIL', d.sku, e.message || e);
      }
      await sleep(3500);
    } else {
      try {
        await kc('POST', '/products/26/offers', { offers: [d] });
        console.log('OFFER-ADD 26', d.sku, d.price);
      } catch (e) {
        console.error('OFFER-ADD FAIL', d.sku, e.message || e);
      }
      await sleep(3500);
    }
  }
}

// 2) Create missing products + offers
for (const item of want) {
  // MN-010 gets a distinct name so it never name-collides with #26 again
  const name =
    item.sku === 'AS-MN-010'
      ? 'Захисний корпус AUTOSTAR APEX Starlink Mini (AS-MN-010)'
      : item.name;

  // skip if already exists by sku
  let existingId = null;
  try {
    const found = await kc('GET', `/products?limit=50&filter[sku]=${encodeURIComponent(item.sku)}`);
    const hit = (found.data || []).find((p) => String(p.sku || '').replace(/-V\d+$/i, '') === item.sku);
    if (hit) existingId = hit.id;
  } catch {
    /* ignore filter support */
  }
  await sleep(3500);

  if (!existingId && item.sku === 'AS-MN-010') {
    // also search by our distinct name
    const all = [];
    for (let page = 1; page <= 3; page++) {
      const res = await kc('GET', `/products?page=${page}&limit=50`);
      all.push(...(res.data || []));
      await sleep(3500);
      if (page >= (res.meta?.last_page || page)) break;
    }
    const hit = all.find(
      (p) =>
        String(p.sku || '').replace(/-V\d+$/i, '') === 'AS-MN-010' ||
        String(p.name || '').includes('(AS-MN-010)'),
    );
    if (hit) existingId = hit.id;
  }

  let productId = existingId;
  if (!productId) {
    const tiers = distinctTiers(item.prices);
    const body = { name, sku: item.sku };
    if (tiers[0]) body.price = tiers[0].price;
    const created = await kc('POST', '/products', body);
    productId = created.id;
    console.log('CREATED', productId, item.sku, name);
    await sleep(3500);
  } else {
    await kc('PUT', `/products/${productId}`, { name, sku: item.sku });
    console.log('EXISTS', productId, item.sku);
    await sleep(3500);
  }

  const offers = offersFrom(item);
  const have = await listOffers(productId);
  await sleep(3500);
  const haveSkus = new Set(have.map((o) => String(o.sku || '')));

  // If product already has a default offer without -V suffix, upgrade it to V1
  const v1 = offers.find((o) => o.sku.endsWith('-V1'));
  if (v1 && have.length && !haveSkus.has(v1.sku)) {
    const def = have.find((o) => o.is_default) || have[0];
    try {
      await kc('PUT', '/offers', {
        offers: [{ id: def.id, sku: v1.sku, price: v1.price, properties: v1.properties }],
      });
      console.log('OFFER-UPD', productId, def.id, v1.sku);
      haveSkus.add(v1.sku);
    } catch (e) {
      console.error('OFFER-UPD FAIL', productId, e.message || e);
    }
    await sleep(3500);
  }

  const toCreate = offers.filter((o) => !haveSkus.has(o.sku));
  if (toCreate.length) {
    if (toCreate.length === offers.length && have.length === 0) {
      // first enable variants: post all
      await kc('POST', `/products/${productId}/offers`, { offers: toCreate });
    } else {
      await kc('POST', `/products/${productId}/offers`, { offers: toCreate });
    }
    console.log(
      'OFFERS',
      productId,
      item.sku,
      toCreate.map((o) => `${o.sku}@${o.price}`).join(','),
    );
  } else {
    console.log('OFFERS-OK', productId, item.sku, 'already present');
  }
  await sleep(3500);
}

// verify counts
const meta = await kc('GET', '/products?limit=1&page=1');
console.log('CRM total after', meta.meta?.total);
const o26 = await listOffers(26);
console.log(
  'offers26 after',
  o26.map((o) => ({ id: o.id, sku: o.sku, price: o.price })),
);
