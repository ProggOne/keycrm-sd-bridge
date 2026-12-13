/**
 * Attach V1/V2/V3 as KeyCRM product OFFERS (variants), not separate products.
 * V1=роздріб, V2=ЗСУ, V3=дилер — only when prices differ.
 *
 * Dry-run default. --apply to write. --probe=ID to test one product first.
 */
import fs from 'node:fs';

const API = process.env.KEYCRM_BASE_URL || 'https://openapi.keycrm.app/v1';
const KEY = process.env.KEYCRM_API_KEY || '';
const APPLY = process.argv.includes('--apply');
const priceArg =
  process.argv.find((a) => a.startsWith('--price='))?.slice(8) ||
  process.argv[process.argv.indexOf('--price') + 1];
const probeId = process.argv.find((a) => a.startsWith('--probe='))?.slice(8);

if (!KEY) {
  console.error('KEYCRM_API_KEY required');
  process.exit(1);
}
if (!priceArg || !fs.existsSync(priceArg)) {
  console.error('--price <json> required');
  process.exit(1);
}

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
  if (!res.ok) {
    throw new Error(`${method} ${urlPath} → ${res.status}: ${text.slice(0, 500)}`);
  }
  return json;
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

async function getProductOffers(productId) {
  // Try dedicated offers list; fall back to empty.
  try {
    const res = await kc('GET', `/offers?limit=50&filter[product_id]=${productId}`);
    return res.data || [];
  } catch {
    try {
      const res = await kc('GET', `/products/${productId}`);
      return res.offers || res.data?.offers || [];
    } catch {
      return [];
    }
  }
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

const priceItems = JSON.parse(fs.readFileSync(priceArg, 'utf8'));
console.log(`mode=${APPLY ? 'APPLY' : 'DRY-RUN'} priceRows=${priceItems.length}`);

const products = await listAllProducts();
console.log('products loaded', products.length);

// Map base AS-* sku / name → product (skip DEL- / ZZZ)
const bySku = new Map();
const byName = new Map();
for (const p of products) {
  if (String(p.name || '').startsWith('ZZZ_ВИДАЛИТИ')) continue;
  const sku = String(p.sku || '').trim();
  if (sku && !sku.startsWith('DEL-')) {
    bySku.set(sku, p);
    bySku.set(sku.replace(/-V\d+$/i, ''), p);
  }
  byName.set(String(p.name || '').replace(/\s+/g, ' ').trim(), p);
}

const plan = [];
for (const item of priceItems) {
  if (String(item.sku).includes('-B') && item.sku !== 'AS-MN-013-B') {
    // keep AS-MN-013-B as its own product
  }
  const tiers = distinctTiers(item.prices);
  if (tiers.length < 2) continue; // no multi-price → no offers needed

  const product =
    bySku.get(item.sku) ||
    bySku.get(`${item.sku}-V1`) ||
    byName.get(String(item.name || '').replace(/\s+/g, ' ').trim());

  if (!product) {
    plan.push({ action: 'skip', sku: item.sku, name: item.name, reason: 'product not found' });
    continue;
  }

  const offers = tiers.map((t) => ({
    sku: `${item.sku}-${t.tag}`,
    price: t.price,
    properties: [{ name: 'Тариф', value: `${t.tag} (${t.label})` }],
  }));

  plan.push({
    action: 'add-offers',
    productId: product.id,
    productName: product.name,
    productSku: product.sku,
    priceSku: item.sku,
    baseSku: item.sku,
    offers,
    has_offers: product.has_offers,
  });
}

console.log(
  'summary',
  JSON.stringify({
    add: plan.filter((p) => p.action === 'add-offers').length,
    skip: plan.filter((p) => p.action === 'skip').length,
    offerCount: plan.reduce((n, p) => n + (p.offers?.length || 0), 0),
  }),
);
for (const p of plan) console.log(JSON.stringify(p));

if (probeId) {
  const step = plan.find((p) => String(p.productId) === String(probeId) && p.action === 'add-offers');
  if (!step) {
    console.error('probe product not in add-offers plan');
    process.exit(1);
  }
  console.log('PROBE existing offers', JSON.stringify(await getProductOffers(step.productId)).slice(0, 800));
  console.log('PROBE create offers for', step.productId, step.offers);
  if (APPLY) {
    const res = await kc('POST', `/products/${step.productId}/offers`, { offers: step.offers });
    console.log('PROBE result', JSON.stringify(res).slice(0, 1500));
    console.log('PROBE after', JSON.stringify(await getProductOffers(step.productId)).slice(0, 800));
  }
  process.exit(0);
}

if (!APPLY) {
  console.log('DRY-RUN only. Re-run with --apply');
  process.exit(0);
}

let fail = 0;
for (const step of plan) {
  if (step.action !== 'add-offers') continue;
  try {
    // Normalize parent product sku (drop leftover -V1).
    if (String(step.productSku || '') !== step.baseSku) {
      await kc('PUT', `/products/${step.productId}`, { sku: step.baseSku, name: step.productName });
      console.log('SKU-FIX', step.productId, step.productSku, '→', step.baseSku);
      await sleep(3500);
    }

    const existing = await getProductOffers(step.productId);
    await sleep(3500);
    const existingSkus = new Set(existing.map((o) => String(o.sku || '')));

    // Update default/existing offer that already holds V1 sku (or product base sku).
    const v1 = step.offers.find((o) => o.sku.endsWith('-V1'));
    const defaultOffer =
      existing.find((o) => String(o.sku || '') === v1?.sku) ||
      existing.find((o) => String(o.sku || '') === step.baseSku) ||
      existing.find((o) => o.is_default) ||
      existing[0];
    if (defaultOffer && v1) {
      try {
        await kc('PUT', '/offers', {
          offers: [
            {
              id: defaultOffer.id,
              sku: v1.sku,
              price: v1.price,
              properties: v1.properties,
            },
          ],
        });
        console.log('OFFER-UPD', step.productId, defaultOffer.id, v1.sku, v1.price);
      } catch (e) {
        console.error('OFFER-UPD FAIL', step.productId, e.message || e);
      }
      await sleep(3500);
      existingSkus.add(v1.sku);
    }

    const toCreate = step.offers.filter((o) => !existingSkus.has(o.sku));
    if (!toCreate.length) {
      console.log('SKIP-CREATE', step.productId, step.productName, 'no new offers');
      continue;
    }
    const res = await kc('POST', `/products/${step.productId}/offers`, { offers: toCreate });
    console.log(
      'OK',
      step.productId,
      step.productName,
      'offers',
      toCreate.map((o) => o.sku).join(','),
    );
    console.log('  resp', JSON.stringify(res).slice(0, 400));
  } catch (e) {
    fail += 1;
    console.error('FAIL', step.productId, e.message || e);
  }
  await sleep(3500);
}
process.exit(fail ? 1 : 0);
