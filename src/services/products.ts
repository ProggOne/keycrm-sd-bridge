import {
  listOffers,
  listProducts,
  type KeycrmOffer,
  type KeycrmProduct,
} from '../clients/keycrm.js';
import * as salesdrive from '../clients/salesdrive.js';
import { cfg } from '../config.js';
import { getDb, getSetting, logEvent, setSetting } from '../db.js';
import { assertTenantId } from '../password.js';
import { formatInternalSku, parseInternalSku } from '../sku.js';

const importLocks = new Set<number>();
const publishLocks = new Set<number>();

export type ProductRow = {
  tenant_id?: number;
  keycrm_product_id: string;
  name: string;
  original_sku: string | null;
  internal_sku: string;
  price: number | null;
  salesdrive_synced_at: string | null;
  updated_at: string;
  keycrm_parent_id?: string | null;
  category_id?: number | null;
};

const KC_CATEGORY_NAMES: Record<number, string> = {
  1: 'Starlink Gen.2',
  2: 'Starlink Gen.3',
  3: 'Starlink Mini',
  4: 'Комплектуючі та аксесуари',
  5: 'Послуги (ремонт, переробка, встановлення)',
};

/** Strip tariff suffix added for SD variant rows: "Name — V1 (Роздріб)". */
export function baseCatalogName(name: string): string {
  return String(name || '')
    .replace(/\s*[—\-–]\s*V[123]\s*\([^)]*\)\s*$/i, '')
    .trim();
}

export function isImportRunning(tenantId?: number): boolean {
  if (tenantId == null) return importLocks.size > 0;
  return importLocks.has(assertTenantId(tenantId));
}

export function isPublishRunning(tenantId?: number): boolean {
  if (tenantId == null) return publishLocks.size > 0;
  return publishLocks.has(assertTenantId(tenantId));
}

function nextSku(tenantId: number): string {
  const tid = assertTenantId(tenantId);
  const clientCode = getSetting(tid, 'client_code', cfg.clientCode);
  const seq = Number(getSetting(tid, 'sku_sequence', '0')) + 1;
  const sku = formatInternalSku(clientCode, seq);
  setSetting(tid, 'sku_sequence', String(seq));
  return sku;
}

function upsertProduct(
  tenantId: number,
  p: {
    keycrmProductId: string;
    name: string;
    originalSku: string | null;
    price: number | null;
    parentId?: string | null;
    categoryId?: number | null;
  },
): 'created' | 'updated' | 'skipped' {
  const tid = assertTenantId(tenantId);
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM products WHERE tenant_id = ? AND keycrm_product_id = ?')
    .get(tid, p.keycrmProductId) as ProductRow | undefined;

  const now = new Date().toISOString();
  const parentId = p.parentId ?? null;
  const categoryId = p.categoryId ?? null;
  if (!existing) {
    const internal = nextSku(tid);
    db.prepare(
      `INSERT INTO products
        (tenant_id, keycrm_product_id, name, original_sku, internal_sku, price, updated_at, keycrm_parent_id, category_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      tid,
      p.keycrmProductId,
      p.name,
      p.originalSku,
      internal,
      p.price,
      now,
      parentId,
      categoryId,
    );
    return 'created';
  }

  const samePrice =
    (existing.price == null && p.price == null) ||
    (existing.price != null && p.price != null && Number(existing.price) === Number(p.price));
  const sameParent = (existing.keycrm_parent_id ?? null) === parentId;
  const sameCat =
    (existing.category_id ?? null) === categoryId ||
    (existing.category_id == null && categoryId == null);
  if (
    existing.name === p.name &&
    (existing.original_sku ?? null) === (p.originalSku ?? null) &&
    samePrice &&
    sameParent &&
    sameCat
  ) {
    return 'skipped';
  }

  // Dirty for SD republish when catalog fields change.
  db.prepare(
    `UPDATE products SET name = ?, original_sku = ?, price = ?, updated_at = ?, salesdrive_synced_at = NULL,
        keycrm_parent_id = ?, category_id = ?
     WHERE tenant_id = ? AND keycrm_product_id = ?`,
  ).run(
    p.name,
    p.originalSku,
    p.price,
    now,
    parentId,
    categoryId,
    tid,
    p.keycrmProductId,
  );
  return 'updated';
}

function pickCatalogPrice(
  price: number | null | undefined,
  minPrice: number | null | undefined,
): number | null {
  if (price != null && Number(price) > 0) return Number(price);
  if (minPrice != null && Number(minPrice) > 0) return Number(minPrice);
  if (price != null) return Number(price);
  return null;
}

function isLiveOffer(o: KeycrmOffer): boolean {
  if (o.is_archived) return false;
  const sku = String(o.sku || '');
  if (/^DEL-/i.test(sku) || /^ZZZ/i.test(sku)) return false;
  const prop = o.properties?.find((p) => /тариф/i.test(String(p.name || '')))?.value;
  if (prop && /ZZZ_ВИДАЛИТИ/i.test(prop)) return false;
  return true;
}

/** SD has no variants — each KeyCRM offer becomes its own catalog row. */
function offerDisplayName(productName: string, o: KeycrmOffer): string {
  const prop = o.properties?.find((p) => /тариф/i.test(String(p.name || '')))?.value;
  if (prop) return `${productName} — ${prop}`;
  if (o.name && o.name !== productName) return o.name;
  const m = String(o.sku || '').match(/-V([123])$/i);
  if (m) {
    const tag =
      m[1] === '1' ? 'V1 (Роздріб)' : m[1] === '2' ? 'V2 (ЗСУ)' : 'V3 (Дилер)';
    return `${productName} — ${tag}`;
  }
  return productName;
}

function flatten(product: KeycrmProduct): Array<{
  keycrmProductId: string;
  name: string;
  originalSku: string | null;
  price: number | null;
  parentId: string | null;
  categoryId: number | null;
}> {
  const categoryId =
    product.category_id != null && Number.isFinite(Number(product.category_id))
      ? Number(product.category_id)
      : null;
  const offers = (product.offers || []).filter(isLiveOffer);
  if (offers.length) {
    return offers.map((o) => ({
      keycrmProductId: `offer:${o.id}`,
      name: offerDisplayName(product.name, o),
      originalSku: o.sku ?? product.sku ?? null,
      price: pickCatalogPrice(o.price ?? product.price, product.min_price),
      parentId: String(product.id),
      categoryId,
    }));
  }
  return [
    {
      keycrmProductId: String(product.id),
      name: product.name,
      originalSku: product.sku ?? null,
      price: pickCatalogPrice(product.price, product.min_price),
      parentId: null,
      categoryId,
    },
  ];
}

async function loadAllOffersByProduct(): Promise<Map<number, KeycrmOffer[]>> {
  const byProduct = new Map<number, KeycrmOffer[]>();
  let page = 1;
  for (;;) {
    const res = await listOffers(page, 50);
    const items = res.data ?? [];
    for (const o of items) {
      const pid = Number(o.product_id);
      if (!Number.isFinite(pid)) continue;
      const list = byProduct.get(pid) || [];
      list.push(o);
      byProduct.set(pid, list);
    }
    const last = res.meta?.last_page ?? res.last_page;
    if (last != null) {
      if (page >= last) break;
    } else if (items.length < 50) {
      break;
    }
    page += 1;
    await new Promise((r) => setTimeout(r, 3500));
  }
  return byProduct;
}

export async function runProductImport(
  tenantId: number,
  trigger: 'initial' | 'manual' | 'cron',
): Promise<{
  created: number;
  updated: number;
  skipped: number;
  removed: number;
  errors: number;
  published?: { upserted: number; errors: number };
}> {
  const tid = assertTenantId(tenantId);
  if (importLocks.has(tid)) {
    throw new Error('product import already running');
  }
  importLocks.add(tid);
  const started = new Date().toISOString();
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let removed = 0;
  let errors = 0;
  const detailParts: string[] = [];
  const seen = new Set<string>();

  try {
    // Product list omits nested offers; SD needs one row per offer (no variants there).
    const offersByProduct = await loadAllOffersByProduct();

    let page = 1;
    for (;;) {
      const res = await listProducts(page, 50);
      const items = res.data ?? [];
      if (!items.length) break;
      for (const product of items) {
        try {
          // Parked junk in KeyCRM (ZZZ_ВИДАЛИТИ / DEL-*) must not land in bridge/SD.
          if (/^ZZZ_ВИДАЛИТИ/i.test(String(product.name || '')) || /^DEL-/i.test(String(product.sku || ''))) {
            continue;
          }
          const nested = offersByProduct.get(product.id);
          if (nested?.length) product.offers = nested;
          for (const row of flatten(product)) {
            seen.add(row.keycrmProductId);
            const r = upsertProduct(tid, row);
            if (r === 'created') created += 1;
            else if (r === 'updated') updated += 1;
            else skipped += 1;
          }
        } catch (e) {
          errors += 1;
          detailParts.push(String(e));
          // Keep local rows for this parent so a flaky item does not become an "orphan".
          seen.add(String(product.id));
          for (const o of product.offers || []) {
            if (o?.id != null) seen.add(`offer:${o.id}`);
          }
          const nested = offersByProduct.get(product.id);
          for (const o of nested || []) {
            if (o?.id != null) seen.add(`offer:${o.id}`);
          }
        }
      }
      const lastPage = res.meta?.last_page ?? res.last_page;
      if (lastPage != null) {
        if (page >= lastPage) break;
      } else if (items.length < 50) {
        break;
      }
      page += 1;
      // KeyCRM rate limit ~20/min
      await new Promise((r) => setTimeout(r, 3500));
    }

    // Full walk finished: drop rows gone from KeyCRM (item errors keep their ids in `seen`).
    if (seen.size > 0) {
      const local = getDb()
        .prepare(
          'SELECT keycrm_product_id, internal_sku FROM products WHERE tenant_id = ?',
        )
        .all(tid) as Array<{ keycrm_product_id: string; internal_sku: string }>;
      const orphans = local.filter((row) => !seen.has(row.keycrm_product_id));
      if (orphans.length) {
        let canDropLocal = true;
        if (getSetting(tid, 'publish_products_to_sd', '1') === '1') {
          try {
            await salesdrive.deleteProducts(orphans.map((o) => o.internal_sku));
          } catch (e) {
            canDropLocal = false;
            errors += 1;
            detailParts.push(
              `sd-delete: ${e instanceof Error ? e.message : String(e)}`,
            );
          }
        }
        if (canDropLocal) {
          const del = getDb().prepare(
            'DELETE FROM products WHERE tenant_id = ? AND keycrm_product_id = ?',
          );
          for (const row of orphans) {
            del.run(tid, row.keycrm_product_id);
            removed += 1;
          }
        }
      }
    }

    setSetting(tid, 'last_product_import_at', new Date().toISOString());
    logEvent({
      tenantId: tid,
      direction: 'keycrm→local',
      entity: 'products',
      entityId: null,
      operation: `import:${trigger}`,
      result: errors ? 'partial' : 'ok',
      detail: `created=${created} updated=${updated} skipped=${skipped} removed=${removed} errors=${errors}`,
    });
  } finally {
    getDb()
      .prepare(
        `INSERT INTO import_runs
          (tenant_id, started_at, finished_at, trigger, created_count, updated_count, skipped_count, error_count, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        tid,
        started,
        new Date().toISOString(),
        trigger,
        created,
        updated,
        skipped,
        errors,
        detailParts.slice(0, 20).join('; ') ||
          (removed ? `removed=${removed}` : null),
      );
    importLocks.delete(tid);
  }

  let published: { upserted: number; errors: number } | undefined;
  if (getSetting(tid, 'publish_products_to_sd', '1') === '1') {
    published = await runProductPublish(tid, trigger === 'cron' ? 'cron' : 'after-import');
  }

  return { created, updated, skipped, removed, errors, published };
}

const PUBLISH_BATCH = 50;

export async function runProductPublish(
  tenantId: number,
  trigger: 'manual' | 'after-import' | 'cron' | 'script' = 'manual',
): Promise<{ upserted: number; errors: number; skipped: number }> {
  const tid = assertTenantId(tenantId);
  if (publishLocks.has(tid)) throw new Error('product publish already running');
  publishLocks.add(tid);
  let upserted = 0;
  let errors = 0;
  let skipped = 0;
  const detailParts: string[] = [];

  try {
    const rows = getDb()
      .prepare(
        `SELECT keycrm_product_id, name, original_sku, internal_sku, price, salesdrive_synced_at, updated_at,
                keycrm_parent_id, category_id
         FROM products WHERE tenant_id = ? ORDER BY id`,
      )
      .all(tid) as ProductRow[];

    const dirty = rows.filter(
      (r) => !r.salesdrive_synced_at || r.salesdrive_synced_at < r.updated_at,
    );
    skipped = rows.length - dirty.length;

    for (let i = 0; i < dirty.length; i += PUBLISH_BATCH) {
      const batch = dirty.slice(i, i + PUBLISH_BATCH);
      try {
        await salesdrive.upsertProducts(
          batch.map((r) => {
            const catId = r.category_id != null ? Number(r.category_id) : null;
            const catName = catId != null ? KC_CATEGORY_NAMES[catId] : undefined;
            return {
              id: r.internal_sku,
              // SD catalog article = KeyCRM original_sku; CLIENT-* stays as stable id only.
              sku: (r.original_sku && r.original_sku.trim()) || r.internal_sku,
              name: r.name,
              costPerItem: r.price != null ? Number(r.price) : 0,
              // Best-effort: SD often ignores category; still send so API changes work later.
              ...(catId != null && catName
                ? { category: { id: catId, name: catName } }
                : {}),
            };
          }),
        );
        const now = new Date().toISOString();
        const mark = getDb().prepare(
          `UPDATE products SET salesdrive_synced_at = ? WHERE tenant_id = ? AND keycrm_product_id = ?`,
        );
        for (const r of batch) mark.run(now, tid, r.keycrm_product_id);
        upserted += batch.length;
      } catch (e) {
        errors += batch.length;
        detailParts.push(e instanceof Error ? e.message : String(e));
      }
    }

    logEvent({
      tenantId: tid,
      direction: 'local→salesdrive',
      entity: 'products',
      entityId: null,
      operation: `publish:${trigger}`,
      result: errors ? 'partial' : 'ok',
      detail: `upserted=${upserted} skipped=${skipped} errors=${errors}${
        detailParts.length ? `; ${detailParts.slice(0, 3).join('; ')}` : ''
      }`,
    });
  } finally {
    publishLocks.delete(tid);
  }

  return { upserted, errors, skipped };
}

/**
 * Match local product for a KeyCRM line:
 * offer:id → bare id → unique parent → sku → exact name → unique base name (V-suffix stripped).
 */
export function findProductForKeycrmLine(
  tenantId: number,
  input: {
    id?: string | number;
    sku?: string | null;
    name?: string | null;
  },
): ProductRow | undefined {
  const tid = assertTenantId(tenantId);
  const db = getDb();
  if (input.id != null && input.id !== '') {
    const raw = String(input.id);
    const byOffer = db
      .prepare('SELECT * FROM products WHERE tenant_id = ? AND keycrm_product_id = ?')
      .get(tid, raw.startsWith('offer:') ? raw : `offer:${raw}`) as ProductRow | undefined;
    if (byOffer) return byOffer;
    const byId = db
      .prepare('SELECT * FROM products WHERE tenant_id = ? AND keycrm_product_id = ?')
      .get(tid, raw) as ProductRow | undefined;
    if (byId) return byId;
    // Order/card may send parent product.id while catalog is offer:* rows.
    const byParent = db
      .prepare(
        `SELECT * FROM products WHERE tenant_id = ? AND keycrm_parent_id = ? LIMIT 2`,
      )
      .all(tid, raw) as ProductRow[];
    if (byParent.length === 1) return byParent[0];
  }
  if (input.sku) {
    const byOrig = db
      .prepare('SELECT * FROM products WHERE tenant_id = ? AND original_sku = ? LIMIT 1')
      .get(tid, input.sku) as ProductRow | undefined;
    if (byOrig) return byOrig;
    const byInternal = db
      .prepare('SELECT * FROM products WHERE tenant_id = ? AND internal_sku = ? LIMIT 1')
      .get(tid, input.sku) as ProductRow | undefined;
    if (byInternal) return byInternal;
  }
  if (input.name) {
    const exact = db
      .prepare('SELECT * FROM products WHERE tenant_id = ? AND name = ? LIMIT 2')
      .all(tid, input.name) as ProductRow[];
    if (exact.length === 1) return exact[0];
    const base = baseCatalogName(input.name).toLowerCase();
    if (base) {
      const all = db
        .prepare('SELECT * FROM products WHERE tenant_id = ?')
        .all(tid) as ProductRow[];
      const byBase = all.filter((r) => baseCatalogName(r.name).toLowerCase() === base);
      if (byBase.length === 1) return byBase[0];
    }
  }
  return undefined;
}

export function findProductByInternalSku(
  tenantId: number,
  sku: string,
): ProductRow | undefined {
  const tid = assertTenantId(tenantId);
  return getDb()
    .prepare('SELECT * FROM products WHERE tenant_id = ? AND internal_sku = ? LIMIT 1')
    .get(tid, sku) as ProductRow | undefined;
}

export type SdOrderLine = {
  /** SalesDrive product id = our CLIENT-* (must exist in SD catalog). */
  id: string;
  sku: string;
  name?: string;
  costPerItem: number;
  amount: number;
};

/** Ensure a local products row exists (assign CLIENT-* once). */
export function ensureLocalProduct(
  tenantId: number,
  p: {
    id?: string | number;
    name?: string;
    sku?: string;
    price?: number;
  },
): ProductRow {
  const tid = assertTenantId(tenantId);
  const existing = findProductForKeycrmLine(tid, p);
  if (existing) return existing;
  const name = String(p.name || 'Товар').trim() || 'Товар';
  const keycrmProductId =
    p.id != null && String(p.id) !== ''
      ? String(p.id)
      : `adhoc:${name.slice(0, 80)}`;
  const again = findProductForKeycrmLine(tid, { id: keycrmProductId, name });
  if (again) return again;
  const now = new Date().toISOString();
  const internal = nextSku(tid);
  getDb()
    .prepare(
      `INSERT INTO products (tenant_id, keycrm_product_id, name, original_sku, internal_sku, price, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(tid, keycrmProductId, name, p.sku ?? null, internal, p.price ?? null, now);
  return findProductForKeycrmLine(tid, { id: keycrmProductId })!;
}

/** KeyCRM → SD line. SalesDrive /handler requires products[].id from catalog. */
export function toSdLineItem(
  tenantId: number,
  p: {
    id?: string | number;
    name?: string;
    sku?: string;
    price?: number;
    quantity?: number;
  },
): SdOrderLine {
  const tid = assertTenantId(tenantId);
  const local = ensureLocalProduct(tid, p);
  // Prefer line price from KeyCRM card/order; catalog local.price is fallback (0 must not win).
  const linePrice = p.price != null && Number(p.price) > 0 ? Number(p.price) : null;
  const catalogPrice = local.price != null && Number(local.price) > 0 ? Number(local.price) : null;
  const costPerItem = linePrice ?? catalogPrice ?? (p.price != null ? Number(p.price) : 0);
  const article = (local.original_sku && local.original_sku.trim()) || local.internal_sku;
  return {
    id: local.internal_sku,
    sku: article,
    name: local.name || p.name,
    costPerItem,
    amount: p.quantity ?? 1,
  };
}

/** Publish CLIENT-* into SD catalog, then return order lines with id. */
export async function ensureSdOrderProducts(
  tenantId: number,
  lines: Array<{
    id?: string | number;
    name?: string;
    sku?: string;
    price?: number;
    quantity?: number;
  }>,
): Promise<SdOrderLine[]> {
  const tid = assertTenantId(tenantId);
  if (!lines.length) return [];
  const mapped = lines.map((p) => toSdLineItem(tid, p));
  await salesdrive.upsertProducts(
    mapped.map((l) => ({
      id: l.id,
      sku: l.sku,
      name: l.name || l.id,
      costPerItem: l.costPerItem,
    })),
  );
  return mapped.map(({ id, sku, amount, costPerItem }) => ({ id, sku, amount, costPerItem }));
}

/**
 * SD → KeyCRM: never send CLIENT-* back (that id lives only in SD catalog).
 * Prefer KeyCRM original_sku when present; otherwise name-only (fallback if no article).
 */
export function toKeycrmOrderLine(
  tenantId: number,
  raw: Record<string, unknown>,
): {
  name: string;
  sku?: string;
  price: number;
  quantity: number;
} {
  const tid = assertTenantId(tenantId);
  const skuRaw = String(raw.sku || raw.id || '');
  const nameRaw = String(raw.name || raw.product_name || raw.text || '');
  const local =
    (skuRaw && findProductByInternalSku(tid, skuRaw)) ||
    findProductForKeycrmLine(tid, { sku: skuRaw || undefined, name: nameRaw || undefined });

  const name = local?.name || nameRaw || 'Товар';
  const price = Number(raw.costPerItem ?? raw.price ?? local?.price ?? 0);
  const quantity = Number(raw.amount ?? raw.quantity ?? 1);

  const orig = local?.original_sku?.trim() || '';
  const sku =
    orig && !parseInternalSku(orig)
      ? orig
      : skuRaw && !parseInternalSku(skuRaw)
        ? skuRaw
        : undefined;

  return sku ? { name, sku, price, quantity } : { name, price, quantity };
}
