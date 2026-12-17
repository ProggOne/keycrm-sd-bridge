/**
 * Compare Autostar prices: price-list vs KeyCRM backup vs current bridge DB.
 * Run on prod:
 *   node scripts/compare-prices-3way.mjs
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const PRICE = process.env.PRICE_JSON || '/tmp/autostar-price-products.json';
const BACKUP =
  process.env.BACKUP_JSON ||
  '/var/www/sirencall-bridge/data/backups/keycrm-products-2026-12-10T15-07-48-213Z.json';
const DB = process.env.BRIDGE_DB || '/var/www/sirencall-bridge/data/bridge.db';
const TENANT = Number(process.env.TENANT_ID || 1);

function expandVariants(item) {
  const { retail, zsu, dealer } = item.prices || {};
  const tiers = [
    { price: retail, label: 'V1', role: 'роздріб' },
    { price: zsu, label: 'V2', role: 'ЗСУ' },
    { price: dealer, label: 'V3', role: 'дилер' },
  ].filter((t) => t.price != null);

  if (!tiers.length) return [{ sku: item.sku, name: item.name, price: null, role: null }];

  const seen = new Set();
  const distinct = [];
  for (const t of tiers) {
    if (seen.has(t.price)) continue;
    seen.add(t.price);
    distinct.push(t);
  }
  if (distinct.length === 1) {
    return [{ sku: item.sku, name: item.name, price: distinct[0].price, role: distinct[0].role }];
  }
  return distinct.map((t, i) => ({
    sku: `${item.sku}-V${i + 1}`,
    baseSku: item.sku,
    name: `${item.name} — V${i + 1} (${t.role})`,
    price: t.price,
    role: t.role,
  }));
}

function num(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function eqPrice(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(Number(a) - Number(b)) < 0.01;
}

const priceItems = JSON.parse(fs.readFileSync(PRICE, 'utf8'));
const backup = JSON.parse(fs.readFileSync(BACKUP, 'utf8'));
const db = new DatabaseSync(DB);

const current = db
  .prepare(
    `SELECT keycrm_product_id, name, original_sku, internal_sku, price, keycrm_parent_id, category_id
     FROM products WHERE tenant_id = ? ORDER BY id`,
  )
  .all(TENANT);

// Expand price list the same way sync did (distinct retail/zsu/dealer → V1/V2/V3).
const priceRows = [];
for (const item of priceItems) {
  for (const v of expandVariants(item)) priceRows.push({ ...v, sheetName: item.name, sheetSku: item.sku });
}

const priceBySku = new Map(priceRows.map((r) => [String(r.sku).toUpperCase(), r]));

// Backup: product-level + any nested offers if present.
const backupBySku = new Map();
const backupNoSku = [];
for (const p of backup) {
  const offers = Array.isArray(p.offers) ? p.offers : [];
  if (offers.length) {
    for (const o of offers) {
      const sku = (o.sku || p.sku || '').trim();
      const row = {
        id: o.id,
        productId: p.id,
        sku,
        name: o.name || p.name,
        price: num(o.price ?? p.price),
        kind: 'offer',
      };
      if (sku) backupBySku.set(sku.toUpperCase(), row);
      else backupNoSku.push(row);
    }
  } else {
    const sku = (p.sku || '').trim();
    const row = {
      id: p.id,
      productId: p.id,
      sku,
      name: p.name,
      price: num(p.price ?? p.min_price),
      kind: 'product',
    };
    if (sku) backupBySku.set(sku.toUpperCase(), row);
    else backupNoSku.push(row);
  }
}

const currentBySku = new Map();
const currentNoSku = [];
for (const r of current) {
  const sku = (r.original_sku || '').trim();
  const row = {
    keycrm_product_id: r.keycrm_product_id,
    sku,
    name: r.name,
    price: num(r.price),
    internal_sku: r.internal_sku,
  };
  if (sku) {
    const key = sku.toUpperCase();
    // Prefer offer rows if duplicate SKU somehow.
    if (!currentBySku.has(key) || String(r.keycrm_product_id).startsWith('offer:')) {
      currentBySku.set(key, row);
    }
  } else currentNoSku.push(row);
}

const allSkus = new Set([
  ...priceBySku.keys(),
  ...backupBySku.keys(),
  ...currentBySku.keys(),
]);

const mismatches = [];
const missingInCurrent = [];
const missingInPrice = [];
const ok = [];
const backupOnlyDiff = [];

for (const sku of [...allSkus].sort()) {
  const p = priceBySku.get(sku);
  const b = backupBySku.get(sku);
  const c = currentBySku.get(sku);

  const row = {
    sku,
    name: c?.name || p?.name || b?.name || '',
    price_list: p?.price ?? null,
    backup: b?.price ?? null,
    current: c?.price ?? null,
    role: p?.role || null,
    in_price: !!p,
    in_backup: !!b,
    in_current: !!c,
  };

  if (p && !c) missingInCurrent.push(row);
  if (c && !p && sku.startsWith('AS-')) missingInPrice.push(row);

  const priceVsCurrent = p && c ? !eqPrice(p.price, c.price) : false;
  const backupVsCurrent = b && c ? !eqPrice(b.price, c.price) : false;
  const priceVsBackup = p && b ? !eqPrice(p.price, b.price) : false;

  if (priceVsCurrent || (p && c && backupVsCurrent && priceVsBackup)) {
    mismatches.push({
      ...row,
      flags: [
        priceVsCurrent ? 'price≠current' : null,
        backupVsCurrent ? 'backup≠current' : null,
        priceVsBackup ? 'price≠backup' : null,
      ].filter(Boolean),
    });
  } else if (p && c && eqPrice(p.price, c.price)) {
    ok.push(row);
  } else if (b && c && !p && backupVsCurrent) {
    backupOnlyDiff.push(row);
  }
}

function summarize(rows) {
  return rows.map((r) => ({
    sku: r.sku,
    name: r.name,
    price_list: r.price_list,
    backup: r.backup,
    current: r.current,
    flags: r.flags,
  }));
}

const report = {
  sources: { PRICE, BACKUP, DB, TENANT },
  counts: {
    price_sheet_items: priceItems.length,
    price_expanded_rows: priceRows.length,
    backup_products: backup.length,
    backup_with_sku: backupBySku.size,
    current_products: current.length,
    current_with_sku: currentBySku.size,
    matched_ok: ok.length,
    price_vs_current_mismatch: mismatches.length,
    in_price_missing_current: missingInCurrent.length,
    in_current_as_not_in_price: missingInPrice.length,
    backup_vs_current_no_price_sku: backupOnlyDiff.length,
    current_without_sku: currentNoSku.length,
  },
  mismatches: summarize(mismatches),
  missingInCurrent: summarize(missingInCurrent),
  missingInPrice: summarize(missingInPrice).slice(0, 50),
  backupOnlyDiff: summarize(backupOnlyDiff).slice(0, 30),
  sampleOk: summarize(ok.slice(0, 8)),
};

const out = '/tmp/price-compare-3way.json';
fs.writeFileSync(out, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.counts, null, 2));
console.log('wrote', out);
console.log('--- mismatches ---');
for (const m of report.mismatches) {
  console.log(
    `${m.sku}\tlist=${m.price_list}\tbackup=${m.backup}\tcur=${m.current}\t${(m.flags || []).join(',')}\t${m.name}`,
  );
}
console.log('--- missing in current (in price) ---');
for (const m of report.missingInCurrent) {
  console.log(`${m.sku}\tlist=${m.price_list}\t${m.name}`);
}
