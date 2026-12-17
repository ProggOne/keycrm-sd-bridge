/**
 * Compare: Autostar price sheet vs KeyCRM pre-sync backup vs current bridge DB.
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const PRICE = process.env.PRICE_JSON || '/tmp/autostar-price-products.json';
const BACKUP =
  process.env.BACKUP_JSON ||
  '/var/www/sirencall-bridge/data/backups/keycrm-products-2026-12-10T15-07-48-213Z.json';
const DB = process.env.BRIDGE_DB || '/var/www/sirencall-bridge/data/bridge.db';
const TENANT = Number(process.env.TENANT_ID || 1);

/** Pre-sync KeyCRM names → price SKU (from keycrm-sync-from-price.mjs). */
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
  'Зʼєднувач RJ-45 (бочка)': 'AS-ACC-005',
  "З'єднувач RJ-45 (бочка)": 'AS-ACC-005',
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

function expandVariants(item) {
  const { retail, zsu, dealer } = item.prices || {};
  const tiers = [
    { price: retail, role: 'роздріб' },
    { price: zsu, role: 'ЗСУ' },
    { price: dealer, role: 'дилер' },
  ].filter((t) => t.price != null && Number(t.price) > 0);
  const seen = new Set();
  const distinct = [];
  for (const t of tiers) {
    const n = Number(t.price);
    if (seen.has(n)) continue;
    seen.add(n);
    distinct.push({ ...t, price: n });
  }
  if (!distinct.length) return [];
  if (distinct.length === 1) {
    return [{ sku: item.sku, price: distinct[0].price, role: distinct[0].role, base: item.sku }];
  }
  return distinct.map((t, i) => ({
    sku: `${item.sku}-V${i + 1}`,
    price: t.price,
    role: t.role,
    base: item.sku,
  }));
}

function eq(a, b) {
  if (a == null || b == null) return false;
  return Math.abs(Number(a) - Number(b)) < 0.01;
}

function stripV(sku) {
  return String(sku || '')
    .replace(/-V[123]$/i, '')
    .toUpperCase();
}

const priceItems = JSON.parse(fs.readFileSync(PRICE, 'utf8'));
const backup = JSON.parse(fs.readFileSync(BACKUP, 'utf8'));
const db = new DatabaseSync(DB);
const current = db
  .prepare(
    `SELECT keycrm_product_id, name, original_sku, price FROM products WHERE tenant_id=?`,
  )
  .all(TENANT);

const priceExpanded = [];
for (const item of priceItems) {
  for (const v of expandVariants(item)) {
    priceExpanded.push({
      ...v,
      name: item.name,
      sheet: {
        retail: item.prices?.retail ?? null,
        zsu: item.prices?.zsu ?? null,
        dealer: item.prices?.dealer ?? null,
      },
    });
  }
}

const currentBySku = new Map();
for (const r of current) {
  const sku = (r.original_sku || '').trim();
  if (!sku) continue;
  currentBySku.set(sku.toUpperCase(), {
    sku,
    name: r.name,
    price: r.price != null ? Number(r.price) : null,
    id: r.keycrm_product_id,
  });
}

const currentByBase = new Map();
for (const [, row] of currentBySku) {
  const base = stripV(row.sku);
  if (!currentByBase.has(base)) currentByBase.set(base, []);
  currentByBase.get(base).push(row);
}

const backupByBaseSku = new Map();
for (const p of backup) {
  const mapped = CRM_NAME_TO_SKU[p.name] || null;
  const sku = (p.sku && String(p.sku).trim()) || mapped;
  if (!sku) continue;
  backupByBaseSku.set(sku.toUpperCase(), {
    id: p.id,
    name: p.name,
    sku,
    price: p.price != null ? Number(p.price) : p.min_price != null ? Number(p.min_price) : null,
  });
}

const rows = [];
for (const p of priceExpanded) {
  const skuKey = p.sku.toUpperCase();
  let cur = currentBySku.get(skuKey) || null;
  let fuzzy = null;
  if (!cur) {
    const baseRows = currentByBase.get(p.base.toUpperCase()) || [];
    const samePrice = baseRows.find((x) => eq(x.price, p.price));
    if (samePrice) {
      cur = samePrice;
      fuzzy = `price-match ${samePrice.sku}`;
    }
  }

  const b = backupByBaseSku.get(p.base.toUpperCase()) || null;
  const status = !cur ? 'missing_in_current' : eq(p.price, cur.price) ? 'ok' : 'mismatch';

  rows.push({
    sku: p.sku,
    base: p.base,
    role: p.role,
    name: p.name,
    price_list: p.price,
    backup: b?.price ?? null,
    backup_name: b?.name ?? null,
    current: cur?.price ?? null,
    current_sku: cur?.sku ?? null,
    fuzzy,
    status,
    sheet: p.sheet,
  });
}

const ok = rows.filter((r) => r.status === 'ok');
const mismatch = rows.filter((r) => r.status === 'mismatch');
const missing = rows.filter((r) => r.status === 'missing_in_current');

const coveredCurrent = new Set();
for (const r of rows) {
  if (r.current_sku) coveredCurrent.add(r.current_sku.toUpperCase());
}
const currentExtra = [...currentBySku.values()].filter(
  (c) => !coveredCurrent.has(c.sku.toUpperCase()) && /^AS-/i.test(c.sku),
);

const backupChanged = [];
const backupSame = [];
for (const [base, b] of backupByBaseSku) {
  const variants = currentByBase.get(base) || [];
  const retail =
    variants.find((v) => /-V1$/i.test(v.sku)) ||
    variants.find((v) => v.sku.toUpperCase() === base) ||
    variants[0];
  if (!retail) {
    backupChanged.push({
      baseSku: b.sku,
      name: b.name,
      backup: b.price,
      current: null,
      current_sku: null,
      status: 'gone',
    });
    continue;
  }
  const row = {
    baseSku: b.sku,
    name: b.name,
    backup: b.price,
    current: retail.price,
    current_sku: retail.sku,
    status: eq(b.price, retail.price) ? 'same' : 'changed',
  };
  if (row.status === 'same') backupSame.push(row);
  else backupChanged.push(row);
}

const report = {
  sources: { PRICE, BACKUP, DB, TENANT },
  counts: {
    price_items: priceItems.length,
    price_expanded: priceExpanded.length,
    backup_products: backup.length,
    backup_mapped: backupByBaseSku.size,
    current_with_sku: currentBySku.size,
    price_vs_current_ok: ok.length,
    price_vs_current_mismatch: mismatch.length,
    price_missing_in_current: missing.length,
    current_as_not_in_price: currentExtra.length,
    backup_vs_current_changed: backupChanged.filter((x) => x.status === 'changed').length,
    backup_vs_current_same: backupSame.length,
    backup_gone: backupChanged.filter((x) => x.status === 'gone').length,
  },
  mismatches: mismatch,
  missing,
  currentExtra,
  backupChanged,
  okSample: ok.slice(0, 15),
};

fs.writeFileSync('/tmp/price-compare-3way.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.counts, null, 2));
console.log('\n=== PRICE vs CURRENT mismatches ===');
for (const m of mismatch) {
  console.log(
    `${m.sku}\tlist=${m.price_list}\tbackup=${m.backup}\tcur=${m.current} (${m.current_sku || '-'})\t${m.name}`,
  );
}
console.log('\n=== PRICE missing in current ===');
for (const m of missing) {
  console.log(`${m.sku}\tlist=${m.price_list}\tbackup=${m.backup}\t${m.name}`);
}
console.log('\n=== BACKUP → CURRENT (retail/sole) changed ===');
for (const m of backupChanged) {
  console.log(
    `${m.baseSku}\tbackup=${m.backup}\tcur=${m.current} (${m.current_sku || '-'})\t${m.status}\t${m.name}`,
  );
}
console.log('\n=== CURRENT AS-* not covered by price ===');
for (const m of currentExtra) {
  console.log(`${m.sku}\tcur=${m.price}\t${m.name}`);
}
