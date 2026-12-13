/**
 * Ensure every multi-tier Autostar product has a V1 (роздріб) offer.
 * Also recreates missing base products that only have a single retail price (e.g. AS-G2-004).
 *
 * Dry-run default. --apply to write.
 *
 *   node scripts/keycrm-fix-missing-v1.mjs --price /tmp/autostar-price-products.json
 *   node scripts/keycrm-fix-missing-v1.mjs --price /tmp/autostar-price-products.json --apply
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
  const db = new DatabaseSync(process.env.BRIDGE_DB || '/var/www/keycrm-sd-bridge/data/bridge.db');
  return db.prepare('SELECT keycrm_api_key FROM accounts WHERE id = 1').get().keycrm_api_key;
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
    { tag: 'V1', label: 'Роздріб', price: prices?.retail },
    { tag: 'V2', label: 'ЗСУ', price: prices?.zsu },
    { tag: 'V3', label: 'Дилер', price: prices?.dealer },
  ].filter((t) => t.price != null && Number(t.price) > 0);
  const seen = new Set();
  const out = [];
  for (const t of raw) {
    const n = Number(t.price);
    if (seen.has(n)) continue;
    seen.add(n);
    out.push({ ...t, price: n });
  }
  return out;
}

async function listAllProducts() {
  const all = [];
  let page = 1;
  for (;;) {
    const res = await kc('GET', `/products?page=${page}&limit=50`);
    const batch = res.data || [];
    all.push(...batch);
    const last = res.meta?.last_page;
    if (last != null) {
      if (page >= last) break;
    } else if (batch.length < 50) break;
    page += 1;
    await sleep(3500);
  }
  return all;
}

async function listAllOffers() {
  const all = [];
  let page = 1;
  for (;;) {
    const res = await kc('GET', `/offers?page=${page}&limit=50`);
    const batch = res.data || [];
    all.push(...batch);
    const last = res.meta?.last_page;
    if (last != null) {
      if (page >= last) break;
    } else if (batch.length < 50) break;
    page += 1;
    await sleep(3500);
  }
  return all;
}

function offerSkuKey(sku) {
  return String(sku || '')
    .trim()
    .toUpperCase();
}

const priceItems = JSON.parse(fs.readFileSync(priceArg, 'utf8'));
console.log(`mode=${APPLY ? 'APPLY' : 'DRY-RUN'} priceRows=${priceItems.length}`);

const products = await listAllProducts();
console.log('products', products.length);
const offers = await listAllOffers();
console.log('offers', offers.length);

const liveProducts = products.filter((p) => !String(p.name || '').startsWith('ZZZ_ВИДАЛИТИ'));
const bySku = new Map();
for (const p of liveProducts) {
  const sku = String(p.sku || '').trim();
  if (!sku || sku.startsWith('DEL-')) continue;
  bySku.set(offerSkuKey(sku), p);
  bySku.set(offerSkuKey(sku.replace(/-V\d+$/i, '')), p);
}

const offersByProduct = new Map();
const offerBySku = new Map();
for (const o of offers) {
  if (o.is_archived) continue;
  const pid = o.product_id;
  if (!offersByProduct.has(pid)) offersByProduct.set(pid, []);
  offersByProduct.get(pid).push(o);
  const s = offerSkuKey(o.sku);
  if (s) offerBySku.set(s, o);
}

const plan = [];

for (const item of priceItems) {
  const tiers = distinctTiers(item.prices);
  if (!tiers.length) {
    plan.push({ action: 'skip', sku: item.sku, reason: 'no prices in sheet' });
    continue;
  }

  const v1Tier = tiers.find((t) => t.tag === 'V1');
  if (!v1Tier) {
    plan.push({ action: 'skip', sku: item.sku, reason: 'no retail tier' });
    continue;
  }

  // Resolve parent: product.sku = base, or any existing V2/V3 offer for this base.
  let product = bySku.get(offerSkuKey(item.sku)) || null;
  if (!product) {
    for (const tag of ['V1', 'V2', 'V3']) {
      const o = offerBySku.get(offerSkuKey(`${item.sku}-${tag}`));
      if (o?.product_id != null) {
        product = liveProducts.find((p) => p.id === o.product_id) || { id: o.product_id, name: item.name, sku: item.sku };
        break;
      }
    }
  }

  // Single retail-only row → product without offer variants.
  if (tiers.length === 1) {
    if (product?.id) {
      const price = Number(product.price ?? product.min_price);
      if (Number.isFinite(price) && Math.abs(price - v1Tier.price) < 0.01) {
        plan.push({ action: 'ok', sku: item.sku, productId: product.id, price: v1Tier.price });
      } else if (Number.isFinite(price)) {
        plan.push({
          action: 'fix-product-price',
          sku: item.sku,
          productId: product.id,
          from: price,
          to: v1Tier.price,
          name: item.name,
        });
      } else {
        plan.push({ action: 'ok', sku: item.sku, productId: product.id, reason: 'product exists' });
      }
    } else if (offerBySku.has(offerSkuKey(item.sku)) || offerBySku.has(offerSkuKey(`${item.sku}-V1`))) {
      plan.push({ action: 'ok', sku: item.sku, reason: 'exists as offer' });
    } else {
      plan.push({
        action: 'create-product',
        sku: item.sku,
        name: item.name,
        price: v1Tier.price,
      });
    }
    continue;
  }

  // Multi-tier: V1 offer must exist with retail price.
  const existingV1 = offerBySku.get(offerSkuKey(`${item.sku}-V1`));

  if (existingV1) {
    const priceOk = Math.abs(Number(existingV1.price) - v1Tier.price) < 0.01;
    if (priceOk) {
      plan.push({
        action: 'ok',
        sku: `${item.sku}-V1`,
        offerId: existingV1.id,
        price: v1Tier.price,
      });
    } else {
      plan.push({
        action: 'update-offer',
        sku: `${item.sku}-V1`,
        offerId: existingV1.id,
        productId: existingV1.product_id,
        fromSku: existingV1.sku,
        fromPrice: existingV1.price,
        toPrice: v1Tier.price,
        properties: [{ name: 'Тариф', value: `V1 (${v1Tier.label})` }],
      });
    }
    continue;
  }

  if (!product?.id) {
    // Truly missing parent — create once with full tier set.
    plan.push({
      action: 'create-product-with-offers',
      sku: item.sku,
      name: item.name,
      offers: tiers.map((t) => ({
        sku: `${item.sku}-${t.tag}`,
        price: t.price,
        properties: [{ name: 'Тариф', value: `${t.tag} (${t.label})` }],
      })),
    });
    continue;
  }

  plan.push({
    action: 'create-v1-offer',
    productId: product.id,
    productName: product.name,
    sku: `${item.sku}-V1`,
    price: v1Tier.price,
    properties: [{ name: 'Тариф', value: `V1 (${v1Tier.label})` }],
    existing: (offersByProduct.get(product.id) || []).map((o) => `${o.sku}=${o.price}`),
  });
}

const counts = plan.reduce((acc, p) => {
  acc[p.action] = (acc[p.action] || 0) + 1;
  return acc;
}, {});
console.log('summary', JSON.stringify(counts));
for (const p of plan.filter((x) => x.action !== 'ok' && x.action !== 'skip')) {
  console.log(JSON.stringify(p));
}

if (!APPLY) {
  console.log('DRY-RUN only. Re-run with --apply');
  process.exit(0);
}

let fail = 0;
for (const step of plan) {
  try {
    if (step.action === 'create-v1-offer') {
      const res = await kc('POST', `/products/${step.productId}/offers`, {
        offers: [{ sku: step.sku, price: step.price, properties: step.properties }],
      });
      console.log('CREATED-V1', step.productId, step.sku, step.price, JSON.stringify(res).slice(0, 200));
      await sleep(3500);
    } else if (step.action === 'update-offer') {
      await kc('PUT', '/offers', {
        offers: [
          {
            id: step.offerId,
            sku: step.sku,
            price: step.toPrice,
            properties: step.properties,
          },
        ],
      });
      console.log('UPDATED', step.offerId, step.fromSku, '→', step.sku, step.toPrice);
      await sleep(3500);
    } else if (step.action === 'fix-product-price') {
      await kc('PUT', `/products/${step.productId}`, { price: step.to, sku: step.sku, name: step.name });
      console.log('PRODUCT-PRICE', step.productId, step.from, '→', step.to);
      await sleep(3500);
    } else if (step.action === 'create-product') {
      const res = await kc('POST', '/products', {
        name: step.name,
        sku: step.sku,
        price: step.price,
      });
      console.log('CREATED-PRODUCT', step.sku, step.price, res?.id || res);
      await sleep(3500);
    } else if (step.action === 'create-product-with-offers') {
      const res = await kc('POST', '/products', {
        name: step.name,
        sku: step.sku,
        price: step.offers[0]?.price,
      });
      const id = res?.id || res?.data?.id;
      console.log('CREATED-PRODUCT', step.sku, id);
      await sleep(3500);
      if (id) {
        await kc('POST', `/products/${id}/offers`, { offers: step.offers });
        console.log(
          'CREATED-OFFERS',
          id,
          step.offers.map((o) => o.sku).join(','),
        );
        await sleep(3500);
      }
    }
  } catch (e) {
    fail += 1;
    console.error('FAIL', step.action, step.sku || step.productId, e.message || e);
    await sleep(3500);
  }
}

process.exit(fail ? 1 : 0);
