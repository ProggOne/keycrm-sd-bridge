import * as keycrm from '../clients/keycrm.js';
import * as salesdrive from '../clients/salesdrive.js';
import { cfg } from '../config.js';
import {
  findLinkByCard,
  findLinkByOrder,
  findLinkBySd,
  getSetting,
  listLinksWithOrder,
  logEvent,
  setLinkProductsFp,
  setSetting,
  upsertLink,
  wasRecentlySynced,
  wasRecentlyTouched,
  type LinkRow,
} from '../db.js';
import {
  isConfirmSdStatus,
  mapLeadRejectReason,
  mapOrderKcToSdHit,
  mapOrderReject,
  mapOrderSdToKc,
  mapPipelineKcToSdHit,
  mapPipelineSdToKc,
} from './mapping.js';
import { ensureSdOrderProducts, toKeycrmOrderLine } from './products.js';
import {
  resolveOrderStatusId,
  resolveOrderStatusNameById,
  resolvePipelineStatusId,
  resolvePipelineStatusNameById,
} from './status-catalog.js';

export type KeycrmHookBody = {
  event?: string;
  context?: Record<string, unknown>;
  entity?: 'pipeline' | 'order';
  status?: string;
  status_name?: string;
  reject_reason?: string;
  card_id?: string | number;
  order_id?: string | number;
  title?: string;
  contact_name?: string;
  contact_phone?: string;
  /** CRM джерело (tests / custom automation); live path prefers OpenAPI card.source. */
  source?: string;
  source_id?: string | number;
  products?: Array<{ name?: string; sku?: string; price?: number; quantity?: number; id?: number }>;
};

export type SalesdriveHookBody = {
  info?: { webhookEvent?: string };
  data?: Record<string, unknown>;
  order?: Record<string, unknown>;
  status?: string | number;
  statusName?: string;
  rejectReason?: string;
  id?: string | number;
};

function pickSdPayload(body: SalesdriveHookBody): Record<string, unknown> {
  return (body.data || body.order || body) as Record<string, unknown>;
}

function sdIdFrom(body: SalesdriveHookBody): string | null {
  const p = pickSdPayload(body);
  const id = p.id ?? p.orderId ?? body.id;
  return id != null ? String(id) : null;
}

function sdStatusName(body: SalesdriveHookBody): string {
  const p = pickSdPayload(body);
  return String(
    body.statusName ?? p.statusName ?? p.status_name ?? p.status ?? body.status ?? '',
  );
}

async function resolveSdStatusName(body: SalesdriveHookBody): Promise<string> {
  const direct = sdStatusName(body).trim();
  if (direct) return direct;
  const p = pickSdPayload(body);
  const rawId = p.statusId ?? (body as { statusId?: unknown }).statusId;
  const id = rawId != null ? Number(rawId) : NaN;
  if (!Number.isFinite(id)) return '';
  return salesdrive.resolveStatusNameById(id);
}

/** SD webhooks often send numeric rejectionReason; resolve to label for reverse maps. */
async function resolveSdRejectionReason(body: SalesdriveHookBody): Promise<string> {
  const p = pickSdPayload(body);
  const raw =
    body.rejectReason ??
    (body as { rejectionReason?: unknown }).rejectionReason ??
    p.rejectionReason ??
    p.rejection_reason ??
    p.rejectReason ??
    '';
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (!/^\d+$/.test(s)) return s;
  const id = Number(s);
  await salesdrive.listStatuses().catch(() => null);
  return salesdrive.getRejectionReasonCache().get(id) || '';
}

/** KeyCRM OpenAPI nests phone/email as string or [{ phone|value|email }]. */
function pickScalar(raw: unknown, keys: string[] = ['phone', 'value', 'number', 'mobil', 'email']): string {
  if (raw == null) return '';
  if (typeof raw === 'string' || typeof raw === 'number') return String(raw).trim();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const p = pickScalar(item, keys);
      if (p) return p;
    }
    return '';
  }
  if (typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    for (const k of keys) {
      if (o[k] != null) {
        const p = pickScalar(o[k], keys);
        if (p) return p;
      }
    }
  }
  return '';
}

function pickPhone(raw: unknown): string {
  return pickScalar(raw, ['phone', 'value', 'number', 'mobil']);
}

function pickEmail(raw: unknown): string {
  return pickScalar(raw, ['email', 'value']);
}

/** First token → fName, remainder → lName (Ukrainian/SD convention). */
export function splitPersonName(full: string): { fName: string; lName: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { fName: '', lName: '' };
  if (parts.length === 1) return { fName: parts[0], lName: '' };
  return { fName: parts[0], lName: parts.slice(1).join(' ') };
}

export type PipelineLeadFields = {
  title: string;
  contactName: string;
  contactFirstName: string;
  contactLastName: string;
  contactPhone: string;
  contactEmail: string;
  managerComment: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmTerm: string;
  utmContent: string;
  /** KeyCRM CRM source (джерело), not UTM. */
  sourceName: string;
  sourceId: string | null;
  products: Array<{ id?: number; name?: string; sku?: string; price?: number; quantity?: number }>;
  statusName: string;
};

/** Extract CRM джерело from KeyCRM card / sparse webhook fields. */
export function extractCardSource(raw: {
  source?: unknown;
  source_id?: unknown;
}): { sourceName: string; sourceId: string | null } {
  let sourceId: string | null = null;
  if (raw.source_id != null && String(raw.source_id).trim() !== '') {
    sourceId = String(raw.source_id).trim();
  }
  const src = raw.source;
  if (typeof src === 'string' && src.trim()) {
    return { sourceName: src.trim(), sourceId };
  }
  if (src && typeof src === 'object') {
    const o = src as Record<string, unknown>;
    if (sourceId == null && o.id != null && String(o.id).trim() !== '') {
      sourceId = String(o.id).trim();
    }
    const name = String(o.name || o.title || o.text || '').trim();
    if (name) return { sourceName: name, sourceId };
  }
  return { sourceName: '', sourceId };
}

export function hasCardSource(sourceName: string, sourceId: string | null): boolean {
  return Boolean(sourceName.trim()) || sourceId != null;
}

export const PIPELINE_ALLOWED_SOURCE_IDS_KEY = 'pipeline_allowed_source_ids';
export const PIPELINE_SOURCES_CATALOG_KEY = 'pipeline_sources_catalog';

export type PipelineSourceCatalogEntry = { id: string; name: string };

/** null = allowlist not configured yet (allow all named sources). */
export function getPipelineAllowedSourceIds(tenantId: number): string[] | null {
  const raw = getSetting(tenantId, PIPELINE_ALLOWED_SOURCE_IDS_KEY, '').trim();
  if (!raw) return null;
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return null;
    return arr.map((x) => String(x));
  } catch {
    return null;
  }
}

export function getPipelineSourcesCatalog(tenantId: number): PipelineSourceCatalogEntry[] {
  const raw = getSetting(tenantId, PIPELINE_SOURCES_CATALOG_KEY, '').trim();
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .map((row) => {
        const o = row as { id?: unknown; name?: unknown };
        const id = o.id != null ? String(o.id).trim() : '';
        if (!id) return null;
        return { id, name: String(o.name || '').trim() };
      })
      .filter((x): x is PipelineSourceCatalogEntry => x != null);
  } catch {
    return [];
  }
}

export function setPipelineSourcesCatalog(
  tenantId: number,
  entries: PipelineSourceCatalogEntry[],
): void {
  setSetting(tenantId, PIPELINE_SOURCES_CATALOG_KEY, JSON.stringify(entries));
}

export function setPipelineAllowedSourceIds(tenantId: number, ids: string[]): void {
  setSetting(tenantId, PIPELINE_ALLOWED_SOURCE_IDS_KEY, JSON.stringify(ids.map(String)));
}

/** Resolve source id from catalog by name (trim + case-insensitive). */
export function resolveSourceIdByName(tenantId: number, sourceName: string): string | null {
  const needle = sourceName.trim().toLowerCase();
  if (!needle) return null;
  const hit = getPipelineSourcesCatalog(tenantId).find(
    (s) => s.name.trim().toLowerCase() === needle,
  );
  return hit?.id ?? null;
}

/**
 * Allowlist gate for pipeline→SD. Missing setting → allow (pre-config).
 * When configured: only listed source ids pass; unknown name/id → deny.
 */
export function isPipelineSourceAllowed(
  tenantId: number,
  sourceName: string,
  sourceId: string | null,
): boolean {
  const allowed = getPipelineAllowedSourceIds(tenantId);
  if (allowed === null) return true;
  let id = sourceId != null && String(sourceId).trim() !== '' ? String(sourceId).trim() : null;
  if (id == null) id = resolveSourceIdByName(tenantId, sourceName || '');
  if (id == null) return false;
  return allowed.includes(id);
}

async function maybeSdStatusNote(
  tenantId: number,
  orderId: string | number,
  note: string,
): Promise<void> {
  if (getSetting(tenantId, 'write_sd_status_notes', '0') !== '1') return;
  await salesdrive.addNote(orderId, note);
}

/**
 * Map SalesDrive delivery payload → KeyCRM shipping.
 * Root cause of "Адрес=1, Київ": branchNumber was preferred over address text ("відділення №1"),
 * and NP warehouse_ref/delivery_service_id were never sent → KeyCRM treated it as street address.
 */
export function toKeycrmShippingFromSd(
  tenantId: number,
  p: Record<string, unknown>,
): Record<string, unknown> {
  const delivery = ((Array.isArray(p.ord_delivery_data)
    ? (p.ord_delivery_data[0] as Record<string, unknown>)
    : undefined) || {}) as Record<string, unknown>;

  const provider = String(delivery.provider || p.deliveryMethod || '').trim();
  const city = String(delivery.cityName || p.city || '').trim();
  const region = String(delivery.areaName || p.region || '').trim();
  const branchRef = String(delivery.branchRef || '').trim();
  const deliveryType = String(delivery.type || '').trim();

  // Prefer human NP address ("відділення №1") over bare branchNumber (1).
  let receivePoint = String(
    delivery.address || p.branch || p.warehouse || p.shipping_address || '',
  ).trim();
  if (!receivePoint && delivery.branchNumber != null && String(delivery.branchNumber).trim() !== '') {
    receivePoint = `відділення №${delivery.branchNumber}`;
  }

  const out: Record<string, unknown> = {};
  if (city) out.shipping_address_city = city;
  if (region) out.shipping_address_region = region;
  if (receivePoint) out.shipping_receive_point = receivePoint;

  const isNp =
    /novaposhta|nova.?posht/i.test(provider) || /Warehouse/i.test(deliveryType) || Boolean(branchRef);
  if (isNp) {
    const ds = Number(getSetting(tenantId, 'keycrm_np_delivery_service_id', '1'));
    if (Number.isFinite(ds) && ds > 0) out.delivery_service_id = ds;
    if (branchRef) out.warehouse_ref = branchRef;
    // KeyCRM UI: without this, NP branch shows as street "Адрес" instead of "Склад".
    if (/Warehouse/i.test(deliveryType) || branchRef) out.is_warehouse = true;
  }

  return out;
}

/** Prefer offer.id so findProduct hits offer:* catalog rows (not parent product id). */
function mapKeycrmProductLine(p: Record<string, unknown>): {
  id?: number;
  name?: string;
  sku?: string;
  price?: number;
  quantity?: number;
} {
  const offerRaw = p.offer;
  const offer = Array.isArray(offerRaw)
    ? (offerRaw[0] as Record<string, unknown> | undefined)
    : (offerRaw as Record<string, unknown> | undefined);
  const offerId = offer?.id != null ? Number(offer.id) : null;
  const parentId = p.id != null ? Number(p.id) : undefined;
  return {
    id:
      offerId != null && Number.isFinite(offerId)
        ? offerId
        : parentId != null && Number.isFinite(parentId)
          ? parentId
          : undefined,
    name: (p.name as string | undefined) || (offer?.name != null ? String(offer.name) : undefined),
    sku: (p.sku as string | undefined) || (offer?.sku != null ? String(offer.sku) : undefined),
    price:
      p.price != null
        ? Number(p.price)
        : offer?.price != null
          ? Number(offer.price)
          : undefined,
    quantity: p.quantity != null ? Number(p.quantity) : undefined,
  };
}

/** Build SD create/update contact+utm fields (no products/status). */
export function toSdLeadPayload(tenantId: number, input: {
  title?: string;
  contactName?: string;
  contactFirstName?: string;
  contactLastName?: string;
  contactPhone?: string;
  contactEmail?: string;
  managerComment?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
}): Record<string, unknown> {
  const split = splitPersonName(input.contactName || '');
  const fName =
    (input.contactFirstName || '').trim() || split.fName || (input.title || '').trim();
  const lName = (input.contactLastName || '').trim() || split.lName;
  const out: Record<string, unknown> = {};
  if (fName) out.fName = fName;
  if (lName) out.lName = lName;
  if (input.contactPhone) out.phone = input.contactPhone;
  if (input.contactEmail) out.email = input.contactEmail;
  if (input.managerComment) out.comment = input.managerComment;
  if (input.utmSource) out.utmSource = input.utmSource;
  if (input.utmMedium) out.utmMedium = input.utmMedium;
  if (input.utmCampaign) out.utmCampaign = input.utmCampaign;
  if (input.utmTerm) out.utmTerm = input.utmTerm;
  if (input.utmContent) out.utmContent = input.utmContent;
  const sdUser = getSetting(tenantId, 'salesdrive_user_id', '').trim();
  if (sdUser && Number(sdUser) > 0) out.userId = Number(sdUser);
  return out;
}

function hydrateFromKeycrmCard(tenantId: number, card: keycrm.KeycrmCard): PipelineLeadFields {
  const contact = (card.contact || {}) as Record<string, unknown>;
  const client = (contact.client ||
    (card as { client?: Record<string, unknown> }).client ||
    {}) as Record<string, unknown>;
  const first = String(contact.first_name || client.first_name || '').trim();
  const last = String(contact.last_name || client.last_name || '').trim();
  const contactName = String(
    contact.full_name ||
      client.full_name ||
      [first, last].filter(Boolean).join(' ') ||
      '',
  ).trim();
  const split = splitPersonName(contactName);
  const contactPhone = pickPhone(
    contact.phone ?? contact.phones ?? client.phone ?? client.phones ?? client.mobil,
  );
  const contactEmail = pickEmail(contact.email ?? contact.emails ?? client.email ?? client.emails);
  const products = Array.isArray(card.products)
    ? card.products.map((p) => mapKeycrmProductLine(p as Record<string, unknown>))
    : [];
  const statusName =
    (card.status_id != null
      ? resolvePipelineStatusNameById(tenantId, card.status_id)
      : null) ||
    String((card as { status?: { title?: string } }).status?.title || '');
  const source = extractCardSource({
    source: card.source,
    source_id: card.source_id,
  });
  return {
    title: String(card.title || ''),
    contactName,
    contactFirstName: first || split.fName,
    contactLastName: last || split.lName,
    contactPhone,
    contactEmail,
    managerComment: String(card.manager_comment || '').trim(),
    utmSource: String(card.utm_source || '').trim(),
    utmMedium: String(card.utm_medium || '').trim(),
    utmCampaign: String(card.utm_campaign || '').trim(),
    utmTerm: String(card.utm_term || '').trim(),
    utmContent: String(card.utm_content || '').trim(),
    sourceName: source.sourceName,
    sourceId: source.sourceId,
    products,
    statusName,
  };
}

export async function handleKeycrmHook(
  tenantId: number,
  body: KeycrmHookBody,
): Promise<{ ok: boolean; detail: string }> {
  const event = String(body.event || '');
  const ctx = (body.context || {}) as Record<string, unknown>;

  // Real KeyCRM automation payload: { event, context:{ id, status_id, ... } } — no status_name/phone/products.
  const isLeadEvent = event === 'lead.change_lead_status' || body.entity === 'pipeline' || (!event && !body.order_id);
  const isOrderEvent =
    event === 'order.change_order_status' ||
    event === 'order.change_payment_status' ||
    body.entity === 'order' ||
    body.order_id != null;

  if (isLeadEvent && !isOrderEvent) {
    const cardId = body.card_id ?? ctx.id;
    if (cardId == null) {
      logEvent({
        tenantId,
        direction: 'keycrm→bridge',
        entity: 'pipeline',
        entityId: null,
        operation: 'hook',
        result: 'ignored',
        detail: `missing card id; event=${event || 'none'}`,
      });
      return { ok: true, detail: 'ignored: missing card id' };
    }

    let statusName = String(body.status_name || body.status || ctx.status || ctx.status_name || '');
    if (!statusName && ctx.status_id != null) {
      statusName = resolvePipelineStatusNameById(tenantId, String(ctx.status_id)) || '';
    }

    let title = String(body.title || ctx.title || '');
    let contactName = String(body.contact_name || '');
    let contactFirstName = '';
    let contactLastName = '';
    let contactPhone = String(body.contact_phone || '');
    let contactEmail = '';
    let managerComment = '';
    let utmSource = '';
    let utmMedium = '';
    let utmCampaign = '';
    let utmTerm = '';
    let utmContent = '';
    let sourceName = String(body.source || '').trim();
    let sourceId =
      body.source_id != null && String(body.source_id).trim() !== ''
        ? String(body.source_id).trim()
        : null;
    let products = body.products || [];

    // Always hydrate: webhook is sparse; email/utm/comment/source only on OpenAPI card.
    try {
      const card = await keycrm.getPipelineCard(String(cardId));
      const h = hydrateFromKeycrmCard(tenantId, card);
      title = title || h.title;
      contactName = contactName || h.contactName;
      contactFirstName = h.contactFirstName;
      contactLastName = h.contactLastName;
      contactPhone = contactPhone || h.contactPhone;
      contactEmail = h.contactEmail;
      managerComment = h.managerComment;
      utmSource = h.utmSource;
      utmMedium = h.utmMedium;
      utmCampaign = h.utmCampaign;
      utmTerm = h.utmTerm;
      utmContent = h.utmContent;
      if (h.sourceName) sourceName = h.sourceName;
      if (h.sourceId != null) sourceId = h.sourceId;
      if (!products.length) products = h.products;
      if (!statusName) statusName = h.statusName;
      if (card.manager_id != null) {
        logEvent({ tenantId, direction: 'keycrm→bridge',
          entity: 'pipeline',
          entityId: String(cardId),
          operation: 'hydrate',
          result: 'ok',
          detail: `manager_id=${card.manager_id}`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logEvent({ tenantId, direction: 'keycrm→bridge',
        entity: 'pipeline',
        entityId: String(cardId),
        operation: 'hydrate',
        result: 'manual',
        detail: /HTTP 404/i.test(msg) ? 'картку не знайдено в KeyCRM' : msg.slice(0, 180),
      });
    }

    if (!statusName) {
      logEvent({ tenantId, direction: 'keycrm→salesdrive',
        entity: 'pipeline',
        entityId: String(cardId),
        operation: 'hook',
        result: 'unmapped',
        detail: `no status_name for status_id=${ctx.status_id ?? '?'}`,
      });
      return { ok: true, detail: 'unmapped: missing status name' };
    }

    return handlePipelineFromKeycrm(tenantId, {
      cardId: String(cardId),
      statusName,
      title,
      contactName,
      contactFirstName,
      contactLastName,
      contactPhone,
      contactEmail,
      managerComment,
      utmSource,
      utmMedium,
      utmCampaign,
      utmTerm,
      utmContent,
      sourceName,
      sourceId,
      products,
      rejectReason: body.reject_reason,
    });
  }

  if (isOrderEvent) {
    const orderId =
      body.order_id ??
      ctx.id ??
      (ctx.target_type === 'order' ? ctx.target_id : null);
    if (orderId == null) {
      logEvent({ tenantId, direction: 'keycrm→bridge',
        entity: 'order',
        entityId: null,
        operation: 'hook',
        result: 'ignored',
        detail: `missing order id; event=${event || 'none'}`,
      });
      return { ok: true, detail: 'ignored: missing order id' };
    }

    let statusName = String(body.status_name || body.status || ctx.status || ctx.status_name || '');
    if (!statusName && ctx.status_id != null) {
      statusName = resolveOrderStatusNameById(tenantId, String(ctx.status_id)) || '';
    }
    // Always hydrate: status webhook has no products; bare GET may omit nested lines.
    let products = body.products || [];
    try {
      const order = await keycrm.getOrder(String(orderId));
      if (!statusName) {
        const fromObj =
          typeof order.status === 'object' && order.status && 'name' in order.status
            ? String((order.status as { name?: string }).name || '')
            : typeof order.status === 'string'
              ? order.status
              : '';
        statusName =
          fromObj ||
          (order.status_id != null ? resolveOrderStatusNameById(tenantId, order.status_id) || '' : '');
      }
      const fromOrder = Array.isArray(order.products)
        ? order.products.map((p) => mapKeycrmProductLine(p as Record<string, unknown>))
        : [];
      if (fromOrder.length) products = fromOrder;
    } catch (err) {
      logEvent({ tenantId, direction: 'keycrm→bridge',
        entity: 'order',
        entityId: String(orderId),
        operation: 'hydrate',
        result: 'manual',
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    if (!statusName) {
      return { ok: true, detail: 'unmapped: missing order status name' };
    }

    return handleOrderFromKeycrm(tenantId, {
      orderId: String(orderId),
      statusName,
      rejectReason: body.reject_reason,
      products,
    });
  }

  logEvent({ tenantId, direction: 'keycrm→bridge',
    entity: 'unknown',
    entityId: null,
    operation: 'hook',
    result: 'ignored',
    detail: `unrecognized payload event=${event || 'none'}`,
  });
  return { ok: true, detail: 'ignored: unrecognized payload' };
}

async function handlePipelineFromKeycrm(tenantId: number, input: {
  cardId: string;
  statusName: string;
  title: string;
  contactName: string;
  contactFirstName?: string;
  contactLastName?: string;
  contactPhone: string;
  contactEmail?: string;
  managerComment?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  sourceName?: string;
  sourceId?: string | null;
  products: Array<{ name?: string; sku?: string; price?: number; quantity?: number }>;
  rejectReason?: string;
}): Promise<{ ok: boolean; detail: string }> {
  const op = `pipeline:${input.statusName}`;
  // Same-direction duplicate + opposite-direction echo (SD webhook bounce).
  if (
    wasRecentlySynced(tenantId, 'keycrm→salesdrive', 'pipeline', input.cardId, op) ||
    wasRecentlySynced(tenantId, 'bridge→salesdrive', 'pipeline', input.cardId, op) ||
    wasRecentlyTouched(tenantId, 'salesdrive→keycrm', 'pipeline', input.cardId)
  ) {
    return { ok: true, detail: 'echo skipped' };
  }

  let link = findLinkByCard(tenantId, input.cardId);

  // Late pipeline event must not roll back logistics after order is linked.
  if (link?.keycrm_order_id) {
    logEvent({ tenantId, direction: 'keycrm→bridge',
      entity: 'pipeline',
      entityId: input.cardId,
      operation: op,
      result: 'ignored',
      detail: 'order already linked; pipeline status ignored',
    });
    return { ok: true, detail: 'ignored: order linked' };
  }

  // Empty CRM джерело → do not create/update SD (site/NTS noise without source).
  if (
    getSetting(tenantId, 'skip_pipeline_without_source', '1') === '1' &&
    !hasCardSource(input.sourceName || '', input.sourceId ?? null)
  ) {
    logEvent({ tenantId, direction: 'keycrm→salesdrive',
      entity: 'pipeline',
      entityId: input.cardId,
      operation: op,
      result: 'skipped',
      detail: 'no source',
    });
    return { ok: true, detail: 'skipped: no source' };
  }

  // Allowlist of CRM sources (admin toggles). Unconfigured → allow all named sources.
  if (
    hasCardSource(input.sourceName || '', input.sourceId ?? null) &&
    !isPipelineSourceAllowed(tenantId, input.sourceName || '', input.sourceId ?? null)
  ) {
    const srcLabel =
      input.sourceId != null
        ? `id=${input.sourceId}`
        : `name=${(input.sourceName || '').trim() || '?'}`;
    logEvent({ tenantId, direction: 'keycrm→salesdrive',
      entity: 'pipeline',
      entityId: input.cardId,
      operation: op,
      result: 'skipped',
      detail: `source not allowed (${srcLabel})`,
    });
    return { ok: true, detail: 'skipped: source not allowed' };
  }

  // KeyCRM «Отклонить лид» moves card to a status named like the reason; webhook has no reject_reason.
  const rejectKey = (input.rejectReason || '').trim() || input.statusName;
  const mappedReject = mapLeadRejectReason(tenantId, rejectKey);
  if (mappedReject) {
    if (!link) {
      logEvent({ tenantId, direction: 'keycrm→salesdrive',
        entity: 'pipeline',
        entityId: input.cardId,
        operation: 'reject',
        result: 'manual',
        detail: 'no SD link yet',
      });
      return { ok: true, detail: 'no link for reject' };
    }
    await salesdrive.updateRequest(link.salesdrive_request_id, {
      status: 'Невідповідальне скасування (Нелід)',
      rejectionReason: mappedReject,
    });
    // List API often hides rejectionReason; note keeps the reason visible in SD communications.
    await salesdrive.addNote(
      link.salesdrive_request_id,
      `[KeyCRM] відхилено: ${rejectKey} → ${mappedReject}`,
    );
    logEvent({ tenantId, direction: 'keycrm→salesdrive',
      entity: 'pipeline',
      entityId: input.cardId,
      operation: 'reject',
      result: 'ok',
      detail: mappedReject,
    });
    return { ok: true, detail: 'lead reject synced' };
  }
  if (input.rejectReason) {
    logEvent({ tenantId, direction: 'keycrm→salesdrive',
      entity: 'pipeline',
      entityId: input.cardId,
      operation: 'reject',
      result: 'unmapped',
      detail: input.rejectReason,
    });
    return { ok: true, detail: 'unmapped reject reason' };
  }

  const mappedStatus = mapPipelineKcToSdHit(tenantId, input.statusName);
  const sdStatus = mappedStatus?.salesdrive_status ?? null;
  if (!sdStatus) {
    logEvent({ tenantId, direction: 'keycrm→salesdrive',
      entity: 'pipeline',
      entityId: input.cardId,
      operation: op,
      result: 'unmapped',
      detail: input.statusName,
    });
    return { ok: true, detail: `unmapped status: ${input.statusName}` };
  }
  const statusPatch: Record<string, unknown> = { status: sdStatus };
  if (mappedStatus?.salesdrive_reason) {
    statusPatch.rejectionReason = mappedStatus.salesdrive_reason;
  }

  if (!link) {
    const products = await ensureSdOrderProducts(tenantId, input.products || []);
    const lead = toSdLeadPayload(tenantId, input);
    if (!lead.fName) lead.fName = 'Lead';
    const created = await salesdrive.createRequest({
      ...lead,
      externalId: `keycrm-card-${input.cardId}`,
      products,
    });
    const sdId = salesdrive.extractSdOrderId(created);
    if (!sdId) throw new Error('SalesDrive createRequest returned no orderId');
    link = upsertLink({ tenantId, salesdriveRequestId: sdId,
      keycrmPipelineCardId: input.cardId,
    });
    await maybeSdStatusNote(tenantId, 
      sdId,
      `[KeyCRM] створено з картки ${input.cardId}${input.title ? `: ${input.title}` : ''}`,
    );
    if (sdStatus !== 'Новий') {
      await salesdrive.updateRequest(sdId, statusPatch);
      if (mappedStatus?.salesdrive_reason) {
        await salesdrive.addNote(
          sdId,
          `[KeyCRM] відмова: ${input.statusName} → ${sdStatus} / ${mappedStatus.salesdrive_reason}`,
        );
      } else {
        await maybeSdStatusNote(tenantId, sdId, `[KeyCRM] статус змінено з KeyCRM: ${input.statusName}`);
      }
    }
    logEvent({ tenantId, direction: 'keycrm→salesdrive',
      entity: 'pipeline',
      entityId: input.cardId,
      operation: 'create+status',
      result: 'ok',
      detail: `sd=${sdId} status=${sdStatus}`,
    });
    return { ok: true, detail: `created sd ${sdId}` };
  }

  // KeyCRM → SD: mirror status (+ backfill contact/utm/products if create was empty).
  const patch: Record<string, unknown> = {
    ...statusPatch,
    ...toSdLeadPayload(tenantId, input),
  };
  if (input.products?.length) {
    patch.products = await ensureSdOrderProducts(tenantId, input.products);
  }
  await salesdrive.updateRequest(link.salesdrive_request_id, patch);
  if (mappedStatus?.salesdrive_reason) {
    await salesdrive.addNote(
      link.salesdrive_request_id,
      `[KeyCRM] відмова: ${input.statusName} → ${sdStatus} / ${mappedStatus.salesdrive_reason}`,
    );
  } else {
    await maybeSdStatusNote(tenantId, 
      link.salesdrive_request_id,
      `[KeyCRM] статус змінено з KeyCRM: ${input.statusName}`,
    );
  }
  logEvent({ tenantId, direction: 'keycrm→salesdrive',
    entity: 'pipeline',
    entityId: input.cardId,
    operation: op,
    result: 'ok',
    detail: mappedStatus?.salesdrive_reason
      ? `${sdStatus} / ${mappedStatus.salesdrive_reason}`
      : sdStatus,
  });
  return { ok: true, detail: `updated sd status ${sdStatus}` };
}

async function handleOrderFromKeycrm(tenantId: number, input: {
  orderId: string;
  statusName: string;
  rejectReason?: string;
  products?: Array<{ name?: string; sku?: string; price?: number; quantity?: number; id?: number }>;
}): Promise<{ ok: boolean; detail: string }> {
  const op = `order:${input.statusName}`;
  if (
    wasRecentlySynced(tenantId, 'keycrm→salesdrive', 'order', input.orderId, op) ||
    wasRecentlyTouched(tenantId, 'salesdrive→keycrm', 'order', input.orderId)
  ) {
    return { ok: true, detail: 'echo skipped' };
  }

  const link = findLinkByOrder(tenantId, input.orderId);
  if (!link) {
    logEvent({ tenantId, direction: 'keycrm→salesdrive',
      entity: 'order',
      entityId: input.orderId,
      operation: 'status',
      result: 'manual',
      detail: 'no link; do not match by phone',
    });
    return { ok: true, detail: 'no link' };
  }

  // Empty hydrate must not wipe SD lines (API sometimes omits nested products).
  const sdProducts =
    input.products?.length ? await ensureSdOrderProducts(tenantId, input.products) : [];
  const productPatch = sdProducts.length ? { products: sdProducts } : {};
  if (sdProducts.length && input.products?.length) {
    setLinkProductsFp(tenantId, 
      link.salesdrive_request_id,
      fingerprintOrderProducts(input.products),
    );
  }

  // Mirror lead reject: webhook often has status only (e.g. cancel reason as status name).
  const rejectKey = (input.rejectReason || '').trim() || input.statusName;
  const mappedReject = mapOrderReject(tenantId, rejectKey);
  if (mappedReject) {
    await salesdrive.updateRequest(link.salesdrive_request_id, {
      status: mappedReject.salesdrive_status,
      rejectionReason: mappedReject.salesdrive_reason,
      ...productPatch,
    });
    // SD list/UI often hides rejectionReason; note makes the reason visible in «Комунікації».
    await salesdrive.addNote(
      link.salesdrive_request_id,
      `[KeyCRM] відмова: ${rejectKey} → ${mappedReject.salesdrive_status} / ${mappedReject.salesdrive_reason}`,
    );
    logEvent({ tenantId, direction: 'keycrm→salesdrive',
      entity: 'order',
      entityId: input.orderId,
      operation: 'reject',
      result: 'ok',
      detail: JSON.stringify({ ...mappedReject, products: sdProducts.length }),
    });
    return { ok: true, detail: 'order reject synced' };
  }
  if (input.rejectReason) {
    logEvent({ tenantId, direction: 'keycrm→salesdrive',
      entity: 'order',
      entityId: input.orderId,
      operation: 'reject',
      result: 'unmapped',
      detail: input.rejectReason,
    });
    return { ok: true, detail: 'unmapped order reject' };
  }

  const mappedStatus = mapOrderKcToSdHit(tenantId, input.statusName);
  const sdStatus = mappedStatus?.salesdrive_status ?? null;
  if (!sdStatus) {
    logEvent({ tenantId, direction: 'keycrm→salesdrive',
      entity: 'order',
      entityId: input.orderId,
      operation: 'status',
      result: 'unmapped',
      detail: input.statusName,
    });
    return { ok: true, detail: `unmapped: ${input.statusName}` };
  }

  const orderStatusPatch: Record<string, unknown> = {
    status: sdStatus,
    ...productPatch,
  };
  if (mappedStatus?.salesdrive_reason) {
    orderStatusPatch.rejectionReason = mappedStatus.salesdrive_reason;
  }
  await salesdrive.updateRequest(link.salesdrive_request_id, orderStatusPatch);
  if (mappedStatus?.salesdrive_reason) {
    await salesdrive.addNote(
      link.salesdrive_request_id,
      `[KeyCRM] відмова: ${input.statusName} → ${sdStatus} / ${mappedStatus.salesdrive_reason}`,
    );
  } else {
    await maybeSdStatusNote(tenantId, 
      link.salesdrive_request_id,
      `[KeyCRM] статус замовлення змінено з KeyCRM: ${input.statusName}`,
    );
  }
  const detailBase = mappedStatus?.salesdrive_reason
    ? `${sdStatus} / ${mappedStatus.salesdrive_reason}`
    : sdStatus;
  logEvent({ tenantId, direction: 'keycrm→salesdrive',
    entity: 'order',
    entityId: input.orderId,
    operation: 'status',
    result: 'ok',
    detail: sdProducts.length ? `${detailBase}; products=${sdProducts.length}` : detailBase,
  });
  return {
    ok: true,
    detail: sdProducts.length ? `${detailBase}; products=${sdProducts.length}` : detailBase,
  };
}

/** Stable fingerprint for KC order lines — poller skips when unchanged. */
export function fingerprintOrderProducts(
  products: Array<{ name?: string; price?: number; quantity?: number }>,
): string {
  return products
    .map(
      (p) =>
        `${String(p.name || '').trim()}|${Number(p.quantity ?? 1)}|${Number(p.price ?? 0)}`,
    )
    .sort()
    .join(';');
}

/** Push products to SD when fingerprint changed. No status field (avoid reject side effects). */
export async function applyOrderProductsIfChanged(
  tenantId: number,
  link: LinkRow,
  products: Array<{ name?: string; sku?: string; price?: number; quantity?: number; id?: number }>,
): Promise<'synced' | 'skipped' | 'empty'> {
  if (!products.length) return 'empty';
  const fp = fingerprintOrderProducts(products);
  if (fp === (link.products_fp || '')) return 'skipped';
  const sdProducts = await ensureSdOrderProducts(tenantId, products);
  if (!sdProducts.length) return 'empty';
  await salesdrive.updateRequest(link.salesdrive_request_id, { products: sdProducts });
  setLinkProductsFp(tenantId, link.salesdrive_request_id, fp);
  logEvent({ tenantId, direction: 'keycrm→salesdrive',
    entity: 'order',
    entityId: link.keycrm_order_id,
    operation: 'products-poll',
    result: 'ok',
    detail: `products=${sdProducts.length}`,
  });
  return 'synced';
}

let productsPollRunning = false;

/** Cron: detect KC order line edits without status webhook (KeyCRM has no product-change event). */
export async function syncLinkedOrderProducts(tenantId: number): Promise<{
  checked: number;
  synced: number;
  skipped: number;
}> {
  if (getSetting(tenantId, 'poll_order_products', '1') !== '1') {
    return { checked: 0, synced: 0, skipped: 0 };
  }
  if (productsPollRunning) return { checked: 0, synced: 0, skipped: 0 };
  productsPollRunning = true;
  let checked = 0;
  let synced = 0;
  let skipped = 0;
  try {
    const links = listLinksWithOrder(tenantId);
    for (let i = 0; i < links.length; i++) {
      const link = links[i]!;
      checked++;
      try {
        const order = await keycrm.getOrder(link.keycrm_order_id!);
        const products = Array.isArray(order.products)
          ? order.products.map((p) => mapKeycrmProductLine(p as Record<string, unknown>))
          : [];
        // Fresh row — products_fp may be stale after prior updates in this process.
        const fresh = findLinkBySd(tenantId, link.salesdrive_request_id) || link;
        const result = await applyOrderProductsIfChanged(tenantId, fresh, products);
        if (result === 'synced') synced++;
        else skipped++;
      } catch (err) {
        skipped++;
        logEvent({ tenantId, direction: 'keycrm→salesdrive',
          entity: 'order',
          entityId: link.keycrm_order_id,
          operation: 'products-poll',
          result: 'manual',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      // KeyCRM ~20 req/min — space getOrder calls (skip in dryRun so tests stay fast).
      if (!cfg.dryRun && i < links.length - 1) {
        await new Promise((r) => setTimeout(r, 3100));
      }
    }
  } finally {
    productsPollRunning = false;
  }
  return { checked, synced, skipped };
}

export async function handleSalesdriveHook(
  tenantId: number,
  body: SalesdriveHookBody,
): Promise<{ ok: boolean; detail: string }> {
  const sdId = sdIdFrom(body);
  const statusName = await resolveSdStatusName(body);
  let rejectReason = await resolveSdRejectionReason(body);
  if (!sdId) {
    return { ok: true, detail: 'ignored: no sd id' };
  }

  const op = `sd:${statusName}`;
  let link = findLinkBySd(tenantId, sdId);
  // Opposite-direction echo: we just pushed this lead/order from KeyCRM.
  if (
    wasRecentlySynced(tenantId, 'salesdrive→keycrm', 'salesdrive', sdId, op) ||
    wasRecentlySynced(tenantId, 'bridge→keycrm', 'salesdrive', sdId, op) ||
    (link?.keycrm_pipeline_card_id &&
      wasRecentlyTouched(tenantId, 'keycrm→salesdrive', 'pipeline', link.keycrm_pipeline_card_id)) ||
    (link?.keycrm_order_id &&
      wasRecentlyTouched(tenantId, 'keycrm→salesdrive', 'order', link.keycrm_order_id))
  ) {
    return { ok: true, detail: 'echo skipped' };
  }

  const confirmName = getSetting(tenantId, 'confirm_sd_status', 'Підтверджено');

  if (isConfirmSdStatus(statusName, confirmName)) {
    return confirmAndCreateOrder(tenantId, sdId, body, link);
  }

  // Ambiguous reverse maps (several KC statuses → one SD Нелід) need the reason.
  // Webhook often omits it — hydrate from SD order when missing.
  if (!rejectReason && link) {
    try {
      const row = await salesdrive.getRequest(sdId);
      const raw = row?.rejectionReason ?? row?.rejection_reason;
      if (raw != null && String(raw).trim()) {
        const s = String(raw).trim();
        if (/^\d+$/.test(s)) {
          await salesdrive.listStatuses().catch(() => null);
          rejectReason = salesdrive.getRejectionReasonCache().get(Number(s)) || '';
        } else {
          rejectReason = s;
        }
      }
    } catch {
      /* keep empty */
    }
  }

  if (statusName.includes('Успішний продаж')) {
    if (link?.keycrm_order_id) {
      const kc = mapOrderSdToKc(tenantId, statusName, rejectReason) || 'Выполнен';
      const statusId = resolveOrderStatusId(tenantId, kc);
      await keycrm.updateOrder(link.keycrm_order_id, {
        ...(statusId != null ? { status_id: statusId } : { status_name: kc }),
      });
      logEvent({ tenantId, direction: 'salesdrive→keycrm',
        entity: 'order',
        entityId: link.keycrm_order_id,
        operation: op,
        result: 'ok',
        detail: 'updated order only',
      });
      return { ok: true, detail: 'order success' };
    }
    if (link?.keycrm_pipeline_card_id) {
      const kc = mapPipelineSdToKc(tenantId, statusName, rejectReason) || 'Виконано';
      const statusId = resolvePipelineStatusId(tenantId, kc);
      await keycrm.updatePipelineCard(link.keycrm_pipeline_card_id, {
        ...(statusId != null ? { status_id: statusId } : { status_name: kc }),
      });
      logEvent({ tenantId, direction: 'salesdrive→keycrm',
        entity: 'pipeline',
        entityId: link.keycrm_pipeline_card_id,
        operation: op,
        result: 'ok',
        detail: 'updated card only',
      });
      return { ok: true, detail: 'pipeline success' };
    }
  }

  if (!link) {
    logEvent({ tenantId, direction: 'salesdrive→keycrm',
      entity: 'salesdrive',
      entityId: sdId,
      operation: op,
      result: 'manual',
      detail: 'no link',
    });
    return { ok: true, detail: 'no link' };
  }

  if (link.keycrm_order_id) {
    const kc = mapOrderSdToKc(tenantId, statusName, rejectReason);
    if (!kc) {
      logEvent({ tenantId, direction: 'salesdrive→keycrm',
        entity: 'order',
        entityId: link.keycrm_order_id,
        operation: op,
        result: 'unmapped',
        detail: rejectReason ? `${statusName} / ${rejectReason}` : statusName,
      });
      return { ok: true, detail: 'unmapped order status' };
    }
    const statusId = resolveOrderStatusId(tenantId, kc);
    await keycrm.updateOrder(link.keycrm_order_id, {
      ...(statusId != null ? { status_id: statusId } : { status_name: kc }),
    });
    logEvent({ tenantId, direction: 'salesdrive→keycrm',
      entity: 'order',
      entityId: link.keycrm_order_id,
      operation: op,
      result: 'ok',
      detail: statusId != null ? `${kc}#${statusId}` : kc,
    });
    return { ok: true, detail: kc };
  }

  if (link.keycrm_pipeline_card_id) {
    const kc = mapPipelineSdToKc(tenantId, statusName, rejectReason);
    if (!kc) {
      logEvent({ tenantId, direction: 'salesdrive→keycrm',
        entity: 'pipeline',
        entityId: link.keycrm_pipeline_card_id,
        operation: op,
        result: 'unmapped',
        detail: rejectReason ? `${statusName} / ${rejectReason}` : statusName,
      });
      return { ok: true, detail: 'unmapped pipeline status' };
    }
    const statusId = resolvePipelineStatusId(tenantId, kc);
    await keycrm.updatePipelineCard(link.keycrm_pipeline_card_id, {
      ...(statusId != null ? { status_id: statusId } : { status_name: kc }),
    });
    logEvent({ tenantId, direction: 'salesdrive→keycrm',
      entity: 'pipeline',
      entityId: link.keycrm_pipeline_card_id,
      operation: op,
      result: 'ok',
      detail: statusId != null ? `${kc}#${statusId}` : kc,
    });
    return { ok: true, detail: kc };
  }

  return { ok: true, detail: 'noop' };
}

async function confirmAndCreateOrder(
  tenantId: number,
  sdId: string,
  body: SalesdriveHookBody,
  link: ReturnType<typeof findLinkBySd>,
): Promise<{ ok: boolean; detail: string }> {
  if (link?.keycrm_order_id) {
    await writeOrderRefToSd(tenantId, sdId, link.keycrm_order_id);
    await salesdrive.updateRequest(sdId, {
      status: getSetting(tenantId, 'post_confirm_sd_status', 'Очікує на збірку'),
    });
    return { ok: true, detail: 'order already exists; ref refreshed' };
  }

  // Webhook is often sparse (no products). Hydrate from SD API, then linked KC card.
  let p = pickSdPayload(body);
  let contact = ((p.primaryContact as Record<string, unknown> | undefined) ||
    (Array.isArray(p.contacts) ? (p.contacts[0] as Record<string, unknown>) : undefined) ||
    {}) as Record<string, unknown>;
  let phone = pickPhone(p.phone ?? p.mobil ?? contact.phone ?? contact.phones);
  let name = String(
    p.fName ||
      p.name ||
      [contact.fName, contact.lName].filter(Boolean).join(' ') ||
      '',
  ).trim();
  let products = (Array.isArray(p.products) ? p.products : []) as unknown[];

  const nameIsPlaceholder = !name || /^(имя и фамилия|ім.?я та прізвище|lead)$/i.test(name);
  if (!products.length || !phone || nameIsPlaceholder) {
    try {
      const full = await salesdrive.getRequest(sdId);
      if (full) {
        p = { ...full, ...p, products: products.length ? products : full.products };
        contact = ((p.primaryContact as Record<string, unknown> | undefined) ||
          (Array.isArray(p.contacts) ? (p.contacts[0] as Record<string, unknown>) : undefined) ||
          contact) as Record<string, unknown>;
        phone = phone || pickPhone(p.phone ?? p.mobil ?? contact.phone ?? contact.phones);
        if (nameIsPlaceholder) {
          name = String(
            p.fName ||
              p.name ||
              [contact.fName, contact.lName].filter(Boolean).join(' ') ||
              '',
          ).trim();
        }
        products = (Array.isArray(p.products) ? p.products : products) as unknown[];
      }
    } catch (err) {
      logEvent({ tenantId, direction: 'salesdrive→keycrm',
        entity: 'salesdrive',
        entityId: sdId,
        operation: 'confirm-hydrate-sd',
        result: 'manual',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if ((!products.length || !phone || !name || /^(имя и фамилия|ім.?я та прізвище|lead)$/i.test(name)) &&
    link?.keycrm_pipeline_card_id) {
    try {
      const card = await keycrm.getPipelineCard(link.keycrm_pipeline_card_id);
      const h = hydrateFromKeycrmCard(tenantId, card);
      phone = phone || h.contactPhone;
      if (!name || /^(имя и фамилия|ім.?я та прізвище|lead)$/i.test(name)) {
        name = h.contactName || [h.contactFirstName, h.contactLastName].filter(Boolean).join(' ');
      }
      if (!products.length && h.products.length) {
        products = h.products.map((x) => ({
          text: x.name,
          name: x.name,
          sku: x.sku,
          price: x.price,
          amount: x.quantity ?? 1,
        }));
      }
    } catch (err) {
      logEvent({ tenantId, direction: 'salesdrive→keycrm',
        entity: 'pipeline',
        entityId: link.keycrm_pipeline_card_id,
        operation: 'confirm-hydrate-kc',
        result: 'manual',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (!name || /^(имя и фамилия|ім.?я та прізвище|lead)$/i.test(name)) {
    name = phone ? `Клієнт ${phone}` : '';
  }

  const missing: string[] = [];
  if (!phone) missing.push('phone');
  if (!name) missing.push('contact name');
  // Products optional like shipping: SD may confirm before lines are filled; KC order still useful.

  if (missing.length) {
    logEvent({ tenantId, direction: 'salesdrive→keycrm',
      entity: 'salesdrive',
      entityId: sdId,
      operation: 'confirm',
      result: 'validation',
      detail: `missing: ${missing.join(', ')}`,
    });
    return { ok: false, detail: `missing required fields: ${missing.join(', ')}` };
  }

  if (!products.length) {
    logEvent({ tenantId, direction: 'salesdrive→keycrm',
      entity: 'salesdrive',
      entityId: sdId,
      operation: 'confirm',
      result: 'ok',
      detail: 'products empty after hydrate; creating order without lines',
    });
  }

  const managerId = getSetting(tenantId, 'manager_id', '');
  const sourceIdRaw = getSetting(tenantId, 'keycrm_order_source_id', '5');
  const sourceId = sourceIdRaw ? Number(sourceIdRaw) : NaN;
  const externalId = `sd-${sdId}`;

  // Shipping is optional: SD often confirms before NP city/branch is filled.
  const shippingBody = toKeycrmShippingFromSd(tenantId, p);

  // Idempotency: if create timed out before, operator retries Confirm — we still only create once via link check above.
  // Root cause of prior 422: KeyCRM requires source_id XOR source_name on POST /order.
  const order = await keycrm.createOrder({
    ...(Number.isFinite(sourceId) && sourceId > 0
      ? { source_id: sourceId }
      : { source_name: 'SalesDrive' }),
    manager_id: managerId ? Number(managerId) : undefined,
    external_id: externalId,
    buyer: { full_name: name, phone },
    ...(Object.keys(shippingBody).length ? { shipping: shippingBody } : {}),
    // CLIENT-* stays in SD only; toKeycrmOrderLine sends original_sku when set, else name.
    ...(products.length
      ? { products: products.map((raw) => toKeycrmOrderLine(tenantId, raw as Record<string, unknown>)) }
      : {}),
  });

  const createdId = (order as { id?: number }).id;
  const orderId =
    createdId != null
      ? String(createdId)
      : (order as { dryRun?: boolean }).dryRun
        ? `dry-order-${sdId}`
        : '';
  if (!orderId) {
    logEvent({ tenantId, direction: 'salesdrive→keycrm',
      entity: 'salesdrive',
      entityId: sdId,
      operation: 'confirm',
      result: 'manual',
      detail: 'create returned no id',
    });
    return { ok: false, detail: 'create order returned no id' };
  }

  upsertLink({ tenantId, salesdriveRequestId: sdId,
    keycrmPipelineCardId: link?.keycrm_pipeline_card_id,
    keycrmOrderId: orderId,
  });

  // SD → KeyCRM: move linked pipeline card after order create.
  // Soft-fail: order already exists; a missing/fake card must not block SD order-ref + status.
  if (link?.keycrm_pipeline_card_id) {
    try {
      const statusId = resolvePipelineStatusId(tenantId, 'Оформлення замовлення');
      await keycrm.updatePipelineCard(link.keycrm_pipeline_card_id, {
        ...(statusId != null ? { status_id: statusId } : { status_name: 'Оформлення замовлення' }),
      });
    } catch (err) {
      logEvent({ tenantId, direction: 'salesdrive→keycrm',
        entity: 'pipeline',
        entityId: link.keycrm_pipeline_card_id,
        operation: 'confirm-card-status',
        result: 'manual',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  await writeOrderRefToSd(tenantId, sdId, orderId);
  await salesdrive.updateRequest(sdId, {
    status: getSetting(tenantId, 'post_confirm_sd_status', 'Очікує на збірку'),
  });

  logEvent({ tenantId, direction: 'salesdrive→keycrm',
    entity: 'order',
    entityId: orderId,
    operation: 'confirm',
    result: 'ok',
    detail: `created from sd=${sdId}; sd→Очікує на збірку`,
  });
  return { ok: true, detail: `created order ${orderId}` };
}

async function writeOrderRefToSd(tenantId: number, sdId: string, orderId: string): Promise<void> {
  const field = getSetting(tenantId, 'salesdrive_keycrm_order_field', '');
  const urlField = getSetting(tenantId, 'salesdrive_keycrm_order_url_field', '');
  const url = keycrm.orderUrl(orderId);
  if (!field && !urlField) {
    logEvent({ tenantId, direction: 'bridge→salesdrive',
      entity: 'salesdrive',
      entityId: sdId,
      operation: 'write-order-ref',
      result: 'skipped',
      detail: 'salesdrive_keycrm_order_field not configured',
    });
    return;
  }
  const data: Record<string, unknown> = {};
  if (field) data[field] = orderId;
  if (urlField) data[urlField] = url;
  await salesdrive.updateRequest(sdId, data);
  logEvent({ tenantId, direction: 'bridge→salesdrive',
    entity: 'salesdrive',
    entityId: sdId,
    operation: 'write-order-ref',
    result: 'ok',
    detail: `${orderId} ${url}`,
  });
}
