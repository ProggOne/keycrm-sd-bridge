/**
 * One-shot: backup KeyCRM catalog → rename/SKU/price from Autostar price → create missing.
 * V1=роздріб, V2=ЗСУ, V3=дилер when those prices differ.
 *
 * Usage (on server, from repo root):
 *   KEYCRM_API_KEY=... KEYCRM_BASE_URL=https://openapi.keycrm.app/v1 \
 *   node scripts/keycrm-sync-from-price.mjs --price /tmp/autostar-price-products.json
 *
 * Dry run (default): no writes. Pass --apply to mutate.
 */
import fs from 'node:fs';
import path from 'node:path';

const API = process.env.KEYCRM_BASE_URL || 'https://openapi.keycrm.app/v1';
const KEY = process.env.KEYCRM_API_KEY || '';
const APPLY = process.argv.includes('--apply');
const priceArg = process.argv.find((a) => a.startsWith('--price='))?.slice(8)
  || process.argv[process.argv.indexOf('--price') + 1];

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
    const err = new Error(`KeyCRM ${method} ${urlPath} → ${res.status}: ${text.slice(0, 500)}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

/** Old KeyCRM name → price list SKU (name match without articles). */
const CRM_NAME_TO_SKU = {
  'Starlink Gen.3 (Rev.4) kit': 'AS-TRM-001',
  'Starlink Mini kit': 'AS-TRM-002',
  'Starlink Mini X kit': 'AS-TRM-003',
  'Starlink Gen.2': 'AS-TRM-005',
  'Захисний корпус PREMIUM (Gen.3)': 'AS-G3-001',
  'Захисний корпус LITE (Gen.3)': 'AS-G3-003',
  'Комплект PREMIUM (Gen.3)': 'AS-G3-004',
  'Комплект LITE (Gen.3)': 'AS-G3-006',
  'Захисний корпус STANDART для Starlink Gen.2': 'AS-G2-001',
  'Захисний корпус LITE для Starlink Gen.2': 'AS-G2-002',
  'Комплект PREMIUM (Gen.2)': 'AS-G2-003',
  'Комплект LITE (Gen.2)': 'AS-G2-004',
  'Захисний корпус APEX PLUS (для Starlink Mini)': 'AS-MN-001',
  'Захисний корпус APEX (для Starlink Mini)': 'AS-MN-002',
  'Захисний корпус APEX LITE (Starlink Mini)': 'AS-MN-003',
  'Комплект APEX PLUS (Starlink Mini)': 'AS-MN-011',
  'Комплект APEX (Starlink Mini)': 'AS-MN-012',
  'Комплект APEX LITE (Starlink Mini)': 'AS-MN-013',
  'Кріплення INTERIOR (для Starlink Mini)': 'AS-MN-007',
  'Комплект INTERIOR (Starlink Mini)': 'AS-MN-008',
  'Starlink Mini із зарядною станцією NRJ MAX': 'AS-MN-009',
  'Комплект APEX PLUS (Starlink Mini X)': 'AS-MX-001',
  'Комплект APEX (Starlink Mini X)': 'AS-MX-002',
  'Комплект APEX LITE (Starlink Mini X)': 'AS-MX-003',
  'Зарядна станція NRJ MAX': 'AS-PWR-002',
  'Зарядна станція AUTOSTAR NRJ AUTO': 'AS-PWR-003',
  'Адаптер живлення 12В для Starlink Gen.3 з ДК': 'AS-PWR-004',
  'Адаптер живлення 12-24V для Starlink Mini': 'AS-PWR-005',
  'Кабель для зарядки від 12В з розємами XT-60/Прикурювач 4м': 'AS-PWR-011',
  'Адаптер живлення 220В для Starlink Mini': 'AS-PWR-012',
  'Інвертор "Foval" 12/220': 'AS-PWR-013',
  'ЗУ 100W для Starlink Mini': 'AS-PWR-014',
  'Оригінальний роутер для Starlink Gen.3': 'AS-ACC-001',
  'Оригінальний роутер для Starlink Gen.2': 'AS-ACC-002',
  'Кабель Starlink 15м (для Gen.2)': 'AS-ACC-004',
  "Зʼєднувач RJ-45 (бочка)": 'AS-ACC-005',
  'З\'єднувач RJ-45 (бочка)': 'AS-ACC-005',
  'Комплект металевих пластин (4 шт.)': 'AS-ACC-006',
  'Антитепловізійний чохол для Starlink Mini': 'AS-ACC-007',
  'Антитепловізійний чохол для Starlink Gen2': 'AS-ACC-008',
  'Антитепловізійний чохол для Starlink Gen3': 'AS-ACC-009',
  'Роутер Ruijee': 'AS-ACC-010',
  'PEO інжектор': 'AS-ACC-011',
  'LAN адаптер Starlink': 'AS-ACC-012',
  'Кабель оригінальний для Starlink Mini DC-DC 15м': 'AS-ACC-013',
  'Кабель DC/Type-C 5 м для Starlink Mini': 'AS-ACC-014',
  'Патч-корд 1м RJ-45': 'AS-ACC-015',
  'Комплект магнітів (4 шт.)': 'AS-ACC-016',
  'Встановлення комплекту Starlink на автобус': 'AS-SRV-001',
  'Пакет PREMIUM (ведення акаунта)': 'AS-SRV-003',
};

/** Price SKUs that must be created if absent (the 8 “new”). */
const FORCE_CREATE_SKUS = new Set([
  'AS-TRM-004',
  'AS-PWR-006',
  'AS-PWR-007',
  'AS-PWR-008',
  'AS-PWR-009',
  'AS-PWR-010',
  'AS-ACC-003',
  'AS-SRV-002',
  'AS-MN-013-B', // duplicate SKU in price sheet (без ЗП)
]);

/** Prefer these price rows when several map to same CRM kit (without charger wording). */
const PREFERRED_SKU_FOR_UPDATE = new Set([
  'AS-MN-011',
  'AS-MN-012',
  'AS-MN-013',
  'AS-MN-001',
  'AS-MN-002',
  'AS-MN-003',
]);

function expandVariants(item) {
  const { retail, zsu, dealer } = item.prices;
  const tiers = [
    { price: retail, label: 'роздріб' },
    { price: zsu, label: 'ЗСУ' },
    { price: dealer, label: 'дилер' },
  ].filter((t) => t.price != null);

  if (tiers.length === 0) {
    return [{ sku: item.sku, name: item.name, price: null, variant: null }];
  }

  // One product per distinct price; tags V1/V2/V3 in order роздріб→ЗСУ→дилер.
  const seen = new Set();
  const distinct = [];
  for (const t of tiers) {
    if (seen.has(t.price)) continue;
    seen.add(t.price);
    distinct.push(t);
  }
  if (distinct.length === 1) {
    return [{ sku: item.sku, name: item.name, price: distinct[0].price, variant: null }];
  }
  return distinct.map((t, i) => {
    const tag = `V${i + 1}`;
    return {
      sku: `${item.sku}-${tag}`,
      name: `${item.name} ${tag}`,
      price: t.price,
      variant: tag,
      role: t.label,
    };
  });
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

function normName(s) {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .replace(/[ʼ'’]/g, "'")
    .trim();
}

const priceItems = JSON.parse(fs.readFileSync(priceArg, 'utf8'));
const bySku = new Map(priceItems.map((p) => [p.sku, p]));

console.log(`mode=${APPLY ? 'APPLY' : 'DRY-RUN'} priceRows=${priceItems.length}`);

const products = await listAllProducts();
const backupDir = path.resolve('data/backups');
fs.mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupPath = path.join(backupDir, `keycrm-products-${stamp}.json`);
fs.writeFileSync(backupPath, JSON.stringify(products, null, 2));
console.log(`backup ${products.length} products → ${backupPath}`);

const byId = new Map(products.map((p) => [p.id, p]));
const byName = new Map();
for (const p of products) {
  byName.set(normName(p.name), p);
}

const plan = [];
const claimedCrmIds = new Set();

// 1) Updates: each CRM product that maps to a price SKU
for (const [crmName, sku] of Object.entries(CRM_NAME_TO_SKU)) {
  const crm = byName.get(normName(crmName));
  const price = bySku.get(sku);
  if (!crm || !price) continue;
  if (claimedCrmIds.has(crm.id)) continue;
  // Prefer canonical kit rows over "with charger" duplicates when both map here
  if (!PREFERRED_SKU_FOR_UPDATE.has(sku)) {
    // ok
  }
  claimedCrmIds.add(crm.id);
  const variants = expandVariants(price);
  const primary = variants[0];
  plan.push({
    action: 'update',
    crmId: crm.id,
    fromName: crm.name,
    toName: primary.name,
    sku: primary.sku,
    price: primary.price,
    priceSku: price.sku,
  });
  for (const extra of variants.slice(1)) {
    plan.push({
      action: 'create',
      toName: extra.name,
      sku: extra.sku,
      price: extra.price,
      priceSku: price.sku,
      reason: `variant ${extra.variant} for existing`,
    });
  }
}

// 2) Creates: 8 new + any price SKU not covered, focusing on FORCE_CREATE
for (const sku of FORCE_CREATE_SKUS) {
  const price = bySku.get(sku);
  if (!price) {
    plan.push({ action: 'skip', sku, reason: 'missing in price json' });
    continue;
  }
  const variants = expandVariants(price);
  for (const v of variants) {
    const existsSku = products.some((p) => String(p.sku || '') === v.sku);
    const existsName = byName.has(normName(v.name));
    if (existsSku || existsName) {
      plan.push({
        action: 'skip',
        sku: v.sku,
        toName: v.name,
        reason: existsSku ? 'sku exists' : 'name exists',
      });
      continue;
    }
    plan.push({
      action: 'create',
      toName: v.name,
      sku: v.sku,
      price: v.price,
      priceSku: price.sku,
      reason: 'new from price',
    });
  }
}

// Also update other price rows that weren't claimed via CRM map (by creating if force not needed)
// For remaining price items that have a CRM map already handled — skip.
// Optionally update CRM products for charger-kit rows as creates only if names differ — skip to avoid dupes.

const summary = {
  updates: plan.filter((p) => p.action === 'update').length,
  creates: plan.filter((p) => p.action === 'create').length,
  skips: plan.filter((p) => p.action === 'skip').length,
};
console.log('plan summary', summary);
for (const step of plan) {
  console.log(JSON.stringify(step));
}

if (!APPLY) {
  console.log('DRY-RUN only. Re-run with --apply to write.');
  process.exit(0);
}

const results = [];
for (const step of plan) {
  try {
    if (step.action === 'update') {
      const body = {
        name: step.toName,
        sku: step.sku,
      };
      if (step.price != null) body.price = step.price;
      const res = await kc('PUT', `/products/${step.crmId}`, body);
      results.push({ ok: true, ...step, id: res?.id ?? step.crmId });
      console.log('UPDATED', step.crmId, step.toName, step.sku);
    } else if (step.action === 'create') {
      const body = {
        name: step.toName,
        sku: step.sku,
      };
      if (step.price != null) body.price = step.price;
      const res = await kc('POST', '/products', body);
      results.push({ ok: true, ...step, id: res?.id });
      console.log('CREATED', res?.id, step.toName, step.sku);
    } else {
      results.push({ ok: true, ...step });
    }
  } catch (e) {
    results.push({ ok: false, ...step, error: String(e.message || e) });
    console.error('FAIL', step, e.message || e);
  }
  await sleep(3500);
}

const resultPath = path.join(backupDir, `keycrm-sync-result-${stamp}.json`);
fs.writeFileSync(resultPath, JSON.stringify({ backupPath, results }, null, 2));
console.log('results →', resultPath);
const fail = results.filter((r) => r.ok === false).length;
process.exit(fail ? 1 : 0);
