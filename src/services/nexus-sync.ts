import * as nexus from '../clients/nexus.js';
import * as salesdrive from '../clients/salesdrive.js';
import {
  findNexusDelivery,
  findNexusLinkByNexusId,
  getNexusProductFpMap,
  getSetting,
  insertNexusDelivery,
  logEvent,
  replaceNexusProductFpMap,
  setSetting,
  upsertNexusLink,
  upsertNexusProductFp,
} from '../db.js';
import { splitPersonName } from './sync.js';

export type NexusHookBody = {
  event?: string;
  order?: nexus.NexusOrder;
  product?: nexus.NexusProduct;
};

const PAYMENT_METHOD_UA: Record<string, string> = {
  cash_on_delivery: 'Накладений платіж',
  cod: 'Накладений платіж',
  prepaid: 'Передплата',
  online: 'Онлайн-оплата',
  card: 'Оплата карткою',
};

/** Pure mapper — no SD/Nexus I/O. Safe for unit tests. */
export function buildSdPayloadFromNexusOrder(order: nexus.NexusOrder): Record<string, unknown> {
  const customer = order.customer || {};
  const delivery = order.delivery || {};
  const items = Array.isArray(order.items) ? order.items : [];
  const split = splitPersonName(String(customer.name || '').trim());

  const commentParts: string[] = [];
  const payMethod = String(order.paymentMethod || '').trim();
  const payMethodKey = payMethod.toLowerCase();
  const payStatus = String(order.paymentStatus || '').trim();
  const payStatusKey = payStatus.toLowerCase();
  const isOnlinePay = payMethodKey === 'online' || payMethodKey === 'card';
  // Online: paid/not paid go to payedAmount/restPay — don't dump raw codes into comment.
  if (!isOnlinePay && (payMethod || payStatus)) {
    commentParts.push(`Оплата: ${[payMethod, payStatus].filter(Boolean).join(' / ')}`);
  }
  if (order.status) commentParts.push(`Nexus status: ${order.status}`);
  if (order.managerNote?.trim()) commentParts.push(order.managerNote.trim());
  const deliveryType = String(delivery.type || '')
    .trim()
    .toLowerCase();
  // Nexus: only Nova Poshta. branch/postomat → відділення; courier → адреса.
  const isWarehouse =
    !deliveryType || deliveryType === 'branch' || deliveryType === 'postomat';
  const isCourier = deliveryType === 'courier';

  if (delivery.comment?.trim()) commentParts.push(`Доставка: ${delivery.comment.trim()}`);
  if (isCourier && delivery.address?.trim()) {
    commentParts.push(`НП адреса: ${delivery.address.trim()}`);
  } else if (isWarehouse && (delivery.cityName || delivery.warehouseName)) {
    commentParts.push(
      `НП: ${[delivery.cityName, delivery.warehouseName].filter(Boolean).join(', ')}`,
    );
  }
  // Cost / dimensions / margin belong on products catalog — never on order comment.
  const landingUrl = items.map((it) => it.productUrl?.trim()).find(Boolean) || '';

  const products = items
    .map((it) => {
      const sku = String(it.sku || '').trim();
      const name = String(it.title || sku || 'товар').trim();
      const id = sku || String(it.id || '').trim() || name;
      if (!id) return null;
      const price = it.price != null ? Number(it.price) : undefined;
      const amount = it.quantity != null ? Number(it.quantity) : 1;
      const row: Record<string, unknown> = {
        id,
        sku: sku || id,
        name,
        amount: Number.isFinite(amount) && amount > 0 ? amount : 1,
      };
      // costPerItem = sell price; costPrice = собівартість (Nexus items[].cost).
      if (price != null && Number.isFinite(price)) row.costPerItem = price;
      const purchase = positiveNumber(it.cost);
      if (purchase != null) row.costPrice = purchase;
      return row;
    })
    .filter(Boolean);

  const out: Record<string, unknown> = {
    externalId: order.id,
  };
  if (split.fName) out.fName = split.fName;
  if (split.lName) out.lName = split.lName;
  if (customer.phone) out.phone = customer.phone;
  if (customer.email) out.email = customer.email;
  if (commentParts.length) out.comment = commentParts.join('. ');
  if (landingUrl) out.storinkaLendingu = landingUrl;
  if (products.length) out.products = products;

  const payUa = PAYMENT_METHOD_UA[payMethod] || (payMethod ? payMethod : '');
  if (payUa) out.payment_method = payUa;

  // Online/card: only paid | failed (pending removed on Nexus side).
  // SD «Оплачено» / «Залишилось» = payedAmount / restPay.
  if (isOnlinePay) {
    const total = Number(order.amount);
    const amount = Number.isFinite(total) && total > 0 ? total : 0;
    const paid = payStatusKey === 'paid';
    const failed = payStatusKey === 'failed' || payStatusKey === 'payment_failed';
    if (paid || failed) {
      out.payedAmount = paid ? amount : 0;
      out.restPay = paid ? 0 : amount;
      if (paid) {
        const rawDate =
          String(order.paymentUpdatedAt || order.updatedAt || order.createdAt || '').trim();
        // SD expects date (YYYY-MM-DD); full ISO can 500 on /api/order/update/.
        const day = rawDate.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
        if (day) out.paymentDate = day;
      }
    }
  }

  // Option name «Нова Пошта» (handler create) — matches SD field data[shipping_method].
  // Never raw courier/pickup (SD auto-adds junk options).
  if (isWarehouse && (delivery.cityRef || delivery.warehouseRef)) {
    out.shipping_method = 'Нова Пошта';
    out.novaposhta = {
      ServiceType: 'WarehouseWarehouse',
      payer: 'Recipient',
      ...(delivery.cityRef
        ? { city: delivery.cityRef, cityName: delivery.cityName || undefined }
        : {}),
      ...(delivery.warehouseRef
        ? {
            branch: delivery.warehouseRef,
            WarehouseNumber: delivery.warehouseRef,
          }
        : {}),
    };
  } else if (isCourier && (delivery.cityRef || delivery.address?.trim())) {
    out.shipping_method = 'Нова Пошта';
    const addr = delivery.address?.trim() || '';
    out.novaposhta = {
      ServiceType: 'WarehouseDoors',
      payer: 'Recipient',
      ...(delivery.cityRef
        ? { city: delivery.cityRef, cityName: delivery.cityName || undefined }
        : delivery.cityName
          ? { cityName: delivery.cityName }
          : {}),
      ...(addr ? { address: addr, Street: addr } : {}),
    };
  }

  return out;
}

/**
 * Note for SD «Комунікації» when online/card hits paid|failed.
 * Comment field stays clean; amounts go to payedAmount/restPay.
 */
export function buildOnlinePaymentNote(order: nexus.NexusOrder): string | null {
  const payMethodKey = String(order.paymentMethod || '').trim().toLowerCase();
  if (payMethodKey !== 'online' && payMethodKey !== 'card') return null;
  const payStatusKey = String(order.paymentStatus || '').trim().toLowerCase();
  const paid = payStatusKey === 'paid';
  const failed = payStatusKey === 'failed' || payStatusKey === 'payment_failed';
  if (!paid && !failed) return null;

  const payUa = PAYMENT_METHOD_UA[payMethodKey] || 'Онлайн-оплата';
  const total = Number(order.amount);
  const amount = Number.isFinite(total) && total > 0 ? total : null;
  const currency = String(order.currency || 'UAH').trim() || 'UAH';
  const parts = [`[Nexus] ${payUa}: ${paid ? 'успішно' : 'неуспішно'}`];
  if (amount != null) parts.push(`${amount} ${currency}`);
  if (paid) {
    const rawDate = String(
      order.paymentUpdatedAt || order.updatedAt || order.createdAt || '',
    ).trim();
    const day = rawDate.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
    if (day) parts.push(`дата ${day}`);
  }
  return `${parts.join('. ')}.`;
}

function normPayStatus(raw: string | null | undefined): string {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (s === 'payment_failed') return 'failed';
  return s;
}

function isTerminalOnlinePayStatus(raw: string | null | undefined): boolean {
  const s = normPayStatus(raw);
  return s === 'paid' || s === 'failed';
}

/**
 * Persist payment_status only when we can actually write the Комунікації note.
 * Root cause of missing notes on new apps: sparse create stored paid|failed without
 * paymentMethod → note skipped; later full update saw same status and skipped again.
 */
export function paymentStatusForLink(
  order: nexus.NexusOrder,
  prevPaymentStatus: string | null | undefined,
): string | null {
  const raw = order.paymentStatus != null ? String(order.paymentStatus) : null;
  if (!raw) return null;
  if (isTerminalOnlinePayStatus(raw) && !buildOnlinePaymentNote(order)) {
    return prevPaymentStatus ?? null;
  }
  return raw;
}

async function maybeAddOnlinePaymentNote(
  sdOrderId: string,
  order: nexus.NexusOrder,
  prevPaymentStatus: string | null | undefined,
): Promise<nexus.NexusOrder> {
  let o = order;
  let note = buildOnlinePaymentNote(o);
  // Sparse webhook/list row: terminal status but no method → refetch once.
  if (!note && isTerminalOnlinePayStatus(o.paymentStatus) && o.id) {
    try {
      const raw = await nexus.getOrder(String(o.id));
      const full = (raw as { order?: nexus.NexusOrder })?.order || raw;
      if (full && typeof full === 'object' && (full as nexus.NexusOrder).id) {
        o = full as nexus.NexusOrder;
        note = buildOnlinePaymentNote(o);
      }
    } catch {
      /* keep sparse */
    }
  }
  if (!note) return o;
  const next = normPayStatus(o.paymentStatus);
  const prev = normPayStatus(prevPaymentStatus);
  // Same terminal status already synced → skip (avoids duplicate on poll/retry).
  if (prev && prev === next) return o;
  await salesdrive.addNote(sdOrderId, note);
  return o;
}

function extractOrderFromBody(body: NexusHookBody | nexus.NexusOrder): nexus.NexusOrder | null {
  if (!body || typeof body !== 'object') return null;
  const asHook = body as NexusHookBody;
  if (asHook.order && typeof asHook.order === 'object' && asHook.order.id) {
    return asHook.order;
  }
  const asOrder = body as nexus.NexusOrder;
  if (asOrder.id && String(asOrder.id).startsWith('NEXUS-')) return asOrder;
  if (asOrder.id && !asHook.event) return asOrder;
  return null;
}

/** Hook body.product, or a bare product object with sku. */
export function extractProductFromBody(
  body: NexusHookBody | nexus.NexusProduct,
): nexus.NexusProduct | null {
  if (!body || typeof body !== 'object') return null;
  const asHook = body as NexusHookBody;
  if (asHook.product && typeof asHook.product === 'object') {
    const sku = String(asHook.product.sku || '').trim();
    if (sku) return asHook.product;
  }
  const asProduct = body as nexus.NexusProduct;
  if (asHook.event && String(asHook.event).startsWith('product.')) {
    const sku = String(asProduct.sku || '').trim();
    if (sku && !asHook.product) return asProduct;
  }
  return null;
}

/** Upsert one Nexus catalog row into SD; skip SD write when fingerprint unchanged. */
export async function ingestNexusProduct(
  tenantId: number,
  product: nexus.NexusProduct,
): Promise<{ ok: boolean; detail: string; skipped?: boolean }> {
  const row = buildSdProductFromNexus(product);
  if (!row) return { ok: false, detail: 'product.sku required' };
  const sku = row.sku;
  const fp = nexusProductFingerprint(product);
  const prev = getNexusProductFpMap(tenantId).get(sku);
  if (prev === fp) {
    return { ok: true, detail: `unchanged sku=${sku}`, skipped: true };
  }
  await salesdrive.upsertProducts([row]);
  upsertNexusProductFp(tenantId, sku, fp);
  logEvent({
    tenantId,
    direction: 'nexus→sd',
    entity: 'product',
    entityId: sku,
    operation: 'upsert',
    result: 'ok',
    detail: prev ? 'updated' : 'created',
  });
  return { ok: true, detail: `upserted sku=${sku}` };
}

export async function ingestNexusOrder(
  tenantId: number,
  order: nexus.NexusOrder,
): Promise<{ ok: boolean; detail: string; sdOrderId?: string }> {
  const nexusId = String(order.id || '').trim();
  if (!nexusId) return { ok: false, detail: 'missing order.id' };

  const payload = buildSdPayloadFromNexusOrder(order);
  const existing = findNexusLinkByNexusId(tenantId, nexusId);

  if (existing) {
    const data: Record<string, unknown> = { ...payload };
    delete data.externalId;
    await salesdrive.updateRequest(existing.sd_order_id, data);
    // Note before link upsert: if addNote fails, retry still sees old payment_status.
    const notedOrder = await maybeAddOnlinePaymentNote(
      existing.sd_order_id,
      order,
      existing.payment_status,
    );
    upsertNexusLink({
      tenantId,
      nexusId,
      sdOrderId: existing.sd_order_id,
      paymentStatus: paymentStatusForLink(notedOrder, existing.payment_status),
      ttn: notedOrder.ttn ? String(notedOrder.ttn) : order.ttn ? String(order.ttn) : null,
    });
    logEvent({
      tenantId,
      direction: 'nexus→sd',
      entity: 'order',
      entityId: nexusId,
      operation: 'update',
      result: 'ok',
      detail: `sd=${existing.sd_order_id}`,
    });
    return { ok: true, detail: `updated sd=${existing.sd_order_id}`, sdOrderId: existing.sd_order_id };
  }

  const created = await salesdrive.createRequest(payload);
  const sdOrderId = salesdrive.extractSdOrderId(created);
  if (!sdOrderId) {
    logEvent({
      tenantId,
      direction: 'nexus→sd',
      entity: 'order',
      entityId: nexusId,
      operation: 'create',
      result: 'error',
      detail: JSON.stringify(created).slice(0, 400),
    });
    return { ok: false, detail: 'SalesDrive create returned no orderId' };
  }

  const notedOrder = await maybeAddOnlinePaymentNote(sdOrderId, order, null);
  upsertNexusLink({
    tenantId,
    nexusId,
    sdOrderId,
    paymentStatus: paymentStatusForLink(notedOrder, null),
    ttn: notedOrder.ttn ? String(notedOrder.ttn) : order.ttn ? String(order.ttn) : null,
  });
  logEvent({
    tenantId,
    direction: 'nexus→sd',
    entity: 'order',
    entityId: nexusId,
    operation: 'create',
    result: 'ok',
    detail: `sd=${sdOrderId}`,
  });
  return { ok: true, detail: `created sd=${sdOrderId}`, sdOrderId };
}

/**
 * Nexus webhook ingest. Always prefer HTTP 200 on duplicates so their
 * retry (up to 8×, backoff 2/4/8 min) stops — dedupe by X-Nexus-Delivery
 * and by order.id (nexus_links) / product sku.
 */
export async function handleNexusHook(
  tenantId: number,
  body: NexusHookBody,
  deliveryId?: string,
): Promise<{ ok: boolean; detail: string; duplicate?: boolean }> {
  const event = String(body.event || '');
  const deliveryKey = String(deliveryId || '').trim();
  if (deliveryKey && findNexusDelivery(tenantId, deliveryKey)) {
    return {
      ok: true,
      detail: `duplicate delivery ${deliveryKey}`,
      duplicate: true,
    };
  }

  // product.updated / product.created → SD product-handler (one SKU).
  if (event.startsWith('product.')) {
    if (event !== 'product.updated' && event !== 'product.created') {
      return { ok: true, detail: `ignored event=${event}` };
    }
    const product = extractProductFromBody(body);
    if (!product) return { ok: false, detail: 'product payload required' };
    const r = await ingestNexusProduct(tenantId, product);
    if (r.ok && deliveryKey) {
      insertNexusDelivery({
        tenantId,
        deliveryId: deliveryKey,
        nexusId: String(product.sku || product.id || ''),
      });
    }
    return { ok: r.ok, detail: r.detail };
  }

  const order = extractOrderFromBody(body);
  if (!order) return { ok: false, detail: 'order payload required' };
  if (event && event !== 'order.created' && event !== 'order.updated') {
    return { ok: true, detail: `ignored event=${event}` };
  }

  // Retry of order.created after we already created → 200, no second SD write.
  const existing = findNexusLinkByNexusId(tenantId, String(order.id || '').trim());
  if (existing && event === 'order.created') {
    if (deliveryKey) insertNexusDelivery({ tenantId, deliveryId: deliveryKey, nexusId: order.id });
    return {
      ok: true,
      detail: `duplicate order sd=${existing.sd_order_id}`,
      duplicate: true,
    };
  }

  const r = await ingestNexusOrder(tenantId, order);
  if (r.ok && deliveryKey) {
    insertNexusDelivery({ tenantId, deliveryId: deliveryKey, nexusId: order.id });
  }
  return { ok: r.ok, detail: r.detail };
}

// TTN SD→Nexus is NOT our job: manager creates TTN in SD on confirm → SD webhook → Nexus parses it.
// Do not poll /api/order/list for tracking (burns SD rate limit).

export async function pollNexusOrdersSince(
  tenantId: number,
): Promise<{ fetched: number; ok: number; errors: number; skippedBackfill?: boolean }> {
  const sinceKey = 'nexus_orders_since';
  const since = getSetting(tenantId, sinceKey, '').trim();
  const pollAt = new Date().toISOString();
  // First run with empty since must NOT pull history — that backfills every old order into SD.
  // Only advance the cursor; next minute polls deltas.
  if (!since) {
    setSetting(tenantId, sinceKey, pollAt);
    return { fetched: 0, ok: 0, errors: 0, skippedBackfill: true };
  }
  const orders = await nexus.listOrders({ since, limit: 100 });
  let ok = 0;
  let errors = 0;
  for (const order of orders) {
    try {
      const r = await ingestNexusOrder(tenantId, order);
      if (r.ok) ok += 1;
      else errors += 1;
    } catch {
      errors += 1;
    }
  }
  setSetting(tenantId, sinceKey, pollAt);
  return { fetched: orders.length, ok, errors };
}

function positiveNumber(v: unknown): number | undefined {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}

function nexusImageUrls(p: nexus.NexusProduct): string[] {
  const out: string[] = [];
  const one = String(p.image || '').trim();
  if (one) out.push(one);
  if (Array.isArray(p.images)) {
    for (const item of p.images) {
      if (typeof item === 'string' && item.trim()) out.push(item.trim());
      else if (item && typeof item === 'object') {
        const full = String((item as { fullsize?: unknown }).fullsize || '').trim();
        if (full) out.push(full);
      }
    }
  }
  return [...new Set(out)];
}

/** Parse Nexus dimensionsCm object (or rare [L,W,H] array). Values are cm. */
export function parseNexusDimensionsCm(
  raw: unknown,
): { length?: number; width?: number; height?: number } {
  if (raw == null) return {};
  if (Array.isArray(raw) && raw.length >= 3) {
    const length = positiveNumber(raw[0]);
    const width = positiveNumber(raw[1]);
    const height = positiveNumber(raw[2]);
    return {
      ...(length != null ? { length } : {}),
      ...(width != null ? { width } : {}),
      ...(height != null ? { height } : {}),
    };
  }
  if (typeof raw !== 'object') return {};
  const o = raw as Record<string, unknown>;
  const length = positiveNumber(o.length ?? o.l);
  const width = positiveNumber(o.width ?? o.w);
  const height = positiveNumber(o.height ?? o.h);
  return {
    ...(length != null ? { length } : {}),
    ...(width != null ? { width } : {}),
    ...(height != null ? { height } : {}),
  };
}

function nexusDescriptionForSd(p: nexus.NexusProduct): string {
  const text = String(p.descriptionText || '').trim();
  if (text) return text;
  return String(p.description || '').trim();
}

/** Fingerprint of API catalog fields (no HTML scrape). Prefix `v3|` re-upserts after description/dims API. */
export function nexusProductFingerprint(p: nexus.NexusProduct): string {
  const dims = parseNexusDimensionsCm(p.dimensionsCm);
  const desc = nexusDescriptionForSd(p);
  return [
    'v3',
    String(p.title || p.name || '').trim(),
    p.price ?? '',
    p.cost ?? '',
    String(p.image || '').trim(),
    String(p.category || '').trim(),
    p.available === false ? '0' : '1',
    String(p.url || '').trim(),
    p.weightKg ?? '',
    dims.length ?? '',
    dims.width ?? '',
    dims.height ?? '',
    desc.length,
    desc.slice(0, 64),
  ].join('|');
}

/** Pure mapper Nexus catalog row → SD product-handler payload. */
export function buildSdProductFromNexus(
  p: nexus.NexusProduct,
): salesdrive.SdProductUpsert | null {
  const sku = String(p.sku || '').trim();
  if (!sku) return null;
  const name = String(p.title || p.name || sku).trim();
  const row: salesdrive.SdProductUpsert = { id: sku, sku, name };

  const price = p.price != null ? Number(p.price) : undefined;
  if (price != null && Number.isFinite(price)) row.costPerItem = price;

  const cost = positiveNumber(p.cost);
  if (cost != null) row.costPrice = cost;

  const images = nexusImageUrls(p);
  if (images.length) row.images = images.map((fullsize) => ({ fullsize }));

  const catName = String(p.category || '').trim();
  if (catName) row.category = { name: catName };

  const pageUrl = String(p.url || '').trim();
  if (pageUrl) row.url = pageUrl;

  const desc = nexusDescriptionForSd(p);
  if (desc) row.description = desc;

  const weight = positiveNumber(p.weightKg);
  if (weight != null) row.weight = weight;

  const dims = parseNexusDimensionsCm(p.dimensionsCm);
  if (dims.length != null) row.length = dims.length;
  if (dims.width != null) row.width = dims.width;
  if (dims.height != null) row.height = dims.height;
  if (dims.length != null && dims.width != null && dims.height != null) {
    const vol = (dims.length * dims.width * dims.height) / 1_000_000;
    if (vol > 0) row.volume = Number(vol.toFixed(6));
  }

  return row;
}

/** Pull plain-text description from Nexus product page. Used only for changed SKUs. */
export async function fetchNexusProductDescription(url: string): Promise<string> {
  const page = String(url || '').trim();
  if (!/^https?:\/\//i.test(page)) return '';
  try {
    const res = await fetch(page, {
      headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': 'sirencall-bridge/1.0' },
    });
    if (!res.ok) return '';
    const html = await res.text();
    const og =
      html.match(/property=["']og:description["']\s+content=["']([^"']+)["']/i) ||
      html.match(/content=["']([^"']+)["']\s+property=["']og:description["']/i);
    if (og?.[1]) return decodeHtmlEntities(og[1]).trim();
    const meta =
      html.match(/name=["']description["']\s+content=["']([^"']+)["']/i) ||
      html.match(/content=["']([^"']+)["']\s+name=["']description["']/i);
    if (meta?.[1]) return decodeHtmlEntities(meta[1]).trim();
    return '';
  } catch {
    return '';
  }
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

/** Pure diff: SD rows whose sku/parameter is not in Nexus SKU set. */
export function sdOrphanSkus(
  sdRows: Array<{ sku?: string; parameter?: string; id?: number | string }>,
  nexusSkus: Set<string>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of sdRows) {
    const sku = String(row.sku || row.parameter || '').trim();
    if (!sku || nexusSkus.has(sku) || seen.has(sku)) continue;
    seen.add(sku);
    out.push(sku);
  }
  return out;
}

/** product-handler delete ids — prefer numeric SD id (sku-only id misses imports). */
export function sdOrphanDeleteIds(
  sdRows: Array<{ sku?: string; parameter?: string; id?: number | string }>,
  nexusSkus: Set<string>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of sdRows) {
    const sku = String(row.sku || row.parameter || '').trim();
    if (!sku || nexusSkus.has(sku)) continue;
    const delId = row.id != null && String(row.id).trim() ? String(row.id).trim() : sku;
    if (seen.has(delId)) continue;
    seen.add(delId);
    out.push(delId);
  }
  return out;
}

/**
 * Nightly Nexus→SD catalog sync.
 * - Paginated GET /products (~6920).
 * - Upsert only new/changed SKUs (fingerprint v3|…|description|weightKg|dims).
 * - Description / weight / dims come from API (no HTML scrape).
 */
export async function syncNexusProductsNightly(
  tenantId: number,
): Promise<{ upserted: number; skipped: number; scraped: number; firstRun: boolean }> {
  const products = await nexus.listProducts();
  const prev = getNexusProductFpMap(tenantId);
  const firstRun = prev.size === 0;
  const changed: nexus.NexusProduct[] = [];
  const nextFp = new Map<string, string>();

  for (const p of products) {
    const sku = String(p.sku || '').trim();
    if (!sku) continue;
    const fp = nexusProductFingerprint(p);
    nextFp.set(sku, fp);
    if (prev.get(sku) !== fp) changed.push(p);
  }

  const rows: salesdrive.SdProductUpsert[] = [];
  for (const p of changed) {
    const row = buildSdProductFromNexus(p);
    if (!row) continue;
    rows.push(row);
  }

  const chunk = 50;
  for (let i = 0; i < rows.length; i += chunk) {
    await salesdrive.upsertProducts(rows.slice(i, i + chunk));
  }
  replaceNexusProductFpMap(tenantId, nextFp);
  setSetting(tenantId, 'nexus_last_product_sync_at', new Date().toISOString());
  logEvent({
    tenantId,
    direction: 'nexus→sd',
    entity: 'product',
    entityId: 'catalog',
    operation: 'nightly',
    result: 'ok',
    detail: `upserted=${rows.length} scraped=0 firstRun=${firstRun} total=${products.length}`,
  });
  return {
    upserted: rows.length,
    skipped: products.length - rows.length,
    scraped: 0,
    firstRun,
  };
}

/**
 * Make SD catalog match Nexus: delete SD orphans, upsert all Nexus rows.
 * Root cause of leftover zero-cost cards: SD kept SKUs removed from Nexus.
 */
export async function reconcileNexusProductsCatalog(tenantId: number): Promise<{
  nexusTotal: number;
  sdTotal: number;
  deleted: number;
  upserted: number;
  orphanSample: string[];
}> {
  const nexusProducts = await nexus.listProducts();
  const nexusSkus = new Set<string>();
  const nextFp = new Map<string, string>();
  const rows: salesdrive.SdProductUpsert[] = [];
  for (const p of nexusProducts) {
    const sku = String(p.sku || '').trim();
    if (!sku) continue;
    nexusSkus.add(sku);
    nextFp.set(sku, nexusProductFingerprint(p));
    const row = buildSdProductFromNexus(p);
    if (row) rows.push(row);
  }

  const sdRows = await salesdrive.listProducts();
  const orphanSkus = sdOrphanSkus(sdRows, nexusSkus);
  const orphanDeleteIds = sdOrphanDeleteIds(sdRows, nexusSkus);

  const chunk = 50;
  for (let i = 0; i < orphanDeleteIds.length; i += chunk) {
    await salesdrive.deleteProducts(orphanDeleteIds.slice(i, i + chunk));
  }
  for (let i = 0; i < rows.length; i += chunk) {
    await salesdrive.upsertProducts(rows.slice(i, i + chunk));
  }

  replaceNexusProductFpMap(tenantId, nextFp);
  setSetting(tenantId, 'nexus_last_product_sync_at', new Date().toISOString());
  logEvent({
    tenantId,
    direction: 'nexus→sd',
    entity: 'product',
    entityId: 'catalog',
    operation: 'reconcile',
    result: 'ok',
    detail: `deleted=${orphanDeleteIds.length} upserted=${rows.length} nexus=${nexusSkus.size} sd_before=${sdRows.length}`,
  });
  return {
    nexusTotal: nexusSkus.size,
    sdTotal: sdRows.length,
    deleted: orphanDeleteIds.length,
    upserted: rows.length,
    orphanSample: orphanSkus.slice(0, 30),
  };
}

/** @deprecated use syncNexusProductsNightly */
export async function syncNexusProductsWeekly(
  tenantId: number,
): Promise<{ upserted: number; skipped: number }> {
  const r = await syncNexusProductsNightly(tenantId);
  return { upserted: r.upserted, skipped: r.skipped };
}
