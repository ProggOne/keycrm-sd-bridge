/**
 * Compare: price sheet vs KeyCRM backup vs bridge catalog vs SalesDrive.
 * SD product-handler has no reliable read (get→500, list→CSRF), so SD side =
 * last successful publish state + spot update OK for sample.
 *
 *   node scripts/compare-prices-4way.mjs
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const PRICE = process.env.PRICE_JSON || '/tmp/autostar-price-products.json';
const BACKUP =
  process.env.BACKUP_JSON ||
  '/var/www/sirencall-bridge/data/backups/keycrm-products-2026-12-10T15-07-48-213Z.json';
const DB = process.env.BRIDGE_DB || '/var/www/sirencall-bridge/data/bridge.db';
const TENANT = Number(process.env.TENANT_ID || 1);
const OUT = process.env.OUT_JSON || '/tmp/price-compare-4way.json';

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

function num(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const db = new DatabaseSync(DB);
const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(TENANT);
if (!account) throw new Error(`account ${TENANT} missing`);

const priceItems = JSON.parse(fs.readFileSync(PRICE, 'utf8'));
const backup = JSON.parse(fs.readFileSync(BACKUP, 'utf8'));
const bridge = db
  .prepare(
    `SELECT keycrm_product_id, name, original_sku, internal_sku, price, salesdrive_synced_at, updated_at
     FROM products WHERE tenant_id = ?`,
  )
  .all(TENANT);

const priceExpanded = [];
for (const item of priceItems) {
  for (const v of expandVariants(item)) {
    priceExpanded.push({ ...v, name: item.name, sheet: item.prices });
  }
}

const bridgeBySku = new Map();
for (const r of bridge) {
  const sku = (r.original_sku || '').trim();
  if (!sku) continue;
  bridgeBySku.set(sku.toUpperCase(), {
    sku,
    name: r.name,
    price: num(r.price),
    id: r.internal_sku,
    keycrm_product_id: r.keycrm_product_id,
    synced: r.salesdrive_synced_at,
    updated: r.updated_at,
    published:
      r.salesdrive_synced_at != null &&
      (!r.updated_at || r.salesdrive_synced_at >= r.updated_at),
  });
}

const backupByBase = new Map();
for (const p of backup) {
  const mapped = CRM_NAME_TO_SKU[p.name] || null;
  const sku = (p.sku && String(p.sku).trim()) || mapped;
  if (!sku) continue;
  backupByBase.set(sku.toUpperCase(), {
    sku,
    name: p.name,
    price: num(p.price ?? p.min_price),
  });
}

const sdBase = String(account.salesdrive_base_url || '').replace(/\/$/, '');
const sdKey = account.salesdrive_api_key;
const formId = Number(account.salesdrive_form_id || 17) || account.salesdrive_form_id;

async function sdUpdateOne(row) {
  const res = await fetch(`${sdBase}/product-handler/`, {
    method: 'POST',
    headers: {
      'X-Api-Key': sdKey,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      action: 'update',
      formId,
      product: [
        {
          id: row.id,
          sku: row.sku,
          name: row.name,
          costPerItem: row.price ?? 0,
        },
      ],
    }),
  });
  const text = await res.text();
  return { ok: res.ok && /success/i.test(text), status: res.status, text: text.slice(0, 200) };
}

const rows = [];
for (const p of priceExpanded) {
  let bridgeRow = bridgeBySku.get(p.sku.toUpperCase()) || null;
  let fuzzy = null;
  if (!bridgeRow) {
    const base = stripV(p.base);
    const same = [...bridgeBySku.values()].filter((x) => stripV(x.sku) === base);
    const hit = same.find((x) => eq(x.price, p.price));
    if (hit) {
      bridgeRow = hit;
      fuzzy = `price-match ${hit.sku}`;
    }
  }
  const bkp = backupByBase.get(p.base.toUpperCase()) || null;

  const flags = [];
  if (!bridgeRow) flags.push('missing_bridge');
  else if (!eq(p.price, bridgeRow.price)) flags.push('price≠bridge');
  if (!bridgeRow?.published) flags.push('not_published_sd');

  rows.push({
    sku: p.sku,
    base: p.base,
    role: p.role,
    name: p.name,
    price_list: p.price,
    backup: bkp?.price ?? null,
    bridge: bridgeRow?.price ?? null,
    bridge_sku: bridgeRow?.sku ?? null,
    bridge_id: bridgeRow?.id ?? null,
    sd_published: !!bridgeRow?.published,
    sd_synced_at: bridgeRow?.synced ?? null,
    fuzzy,
    flags,
    status: flags.length ? 'bad' : 'ok',
  });
}

// Spot-check SD write for first 8 ok + all bad-with-bridge rows (max 20)
const spotTargets = [
  ...rows.filter((r) => r.status === 'ok' && r.bridge_id).slice(0, 8),
  ...rows.filter((r) => r.bridge_id && r.flags.includes('price≠bridge')).slice(0, 5),
  ...rows.filter((r) => r.flags.includes('not_published_sd') && r.bridge_id).slice(0, 7),
].slice(0, 20);

const sdSpot = [];
for (const r of spotTargets) {
  const bridgeRow = bridgeBySku.get((r.bridge_sku || r.sku).toUpperCase());
  if (!bridgeRow) continue;
  const res = await sdUpdateOne({
    id: bridgeRow.id,
    sku: bridgeRow.sku,
    name: bridgeRow.name,
    price: r.price_list,
  });
  sdSpot.push({
    sku: r.sku,
    bridge_id: bridgeRow.id,
    price: r.price_list,
    ...res,
  });
}

const ok = rows.filter((r) => r.status === 'ok');
const bad = rows.filter((r) => r.status === 'bad');
const report = {
  sources: { PRICE, BACKUP, DB, TENANT, sdBase, formId },
  sd_note:
    'SalesDrive product-handler get/list unavailable (get 500, list CSRF). SD checked via publish flags + spot update.',
  counts: {
    price_items: priceItems.length,
    price_expanded: priceExpanded.length,
    backup_mapped: backupByBase.size,
    bridge_as: [...bridgeBySku.keys()].filter((k) => k.startsWith('AS-')).length,
    ok: ok.length,
    bad: bad.length,
    missing_bridge: bad.filter((r) => r.flags.includes('missing_bridge')).length,
    price_ne_bridge: bad.filter((r) => r.flags.includes('price≠bridge')).length,
    not_published_sd: bad.filter((r) => r.flags.includes('not_published_sd')).length,
    sd_spot_ok: sdSpot.filter((s) => s.ok).length,
    sd_spot_fail: sdSpot.filter((s) => !s.ok).length,
  },
  bad,
  sdSpot,
  okSample: ok.slice(0, 15),
};

fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.counts, null, 2));
console.log('\n=== BAD ===');
for (const r of bad) {
  console.log(
    `${r.sku}\tlist=${r.price_list}\tbackup=${r.backup}\tbridge=${r.bridge}\tpublished=${r.sd_published}\t[${r.flags.join(',')}]\t${r.name}`,
  );
}
console.log('\n=== SD spot update ===');
for (const s of sdSpot) {
  console.log(`${s.sku}\t${s.bridge_id}\tprice=${s.price}\tok=${s.ok}\t${s.status}\t${s.text}`);
}
console.log('wrote', OUT);
