import { tryAccount } from '../account-context.js';
import { cfg } from '../config.js';
import { jsonFetch } from './http.js';

function sdCreds() {
  const a = tryAccount();
  if (a) return a.salesdrive;
  if (cfg.dryRun) return cfg.salesdrive;
  throw new Error('account context missing');
}

function accountIdForCache(): number {
  return tryAccount()?.id ?? 0;
}

function headers(): HeadersInit {
  return {
    'X-Api-Key': sdCreds().apiKey,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

export type SdCreateResult = {
  success?: boolean;
  data?: { orderId?: number; userId?: number };
  orderId?: number;
  dryRun?: boolean;
};

export async function createRequest(payload: Record<string, unknown>): Promise<SdCreateResult> {
  const creds = sdCreds();
  const body = {
    ...payload,
    getResultData: 1,
    ...(creds.formId ? { formId: Number(creds.formId) || creds.formId } : {}),
  };
  return jsonFetch(`${creds.baseUrl}/handler/`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
    dryLabel: 'salesdrive.createRequest',
  });
}

export async function updateRequest(
  orderId: string | number,
  data: Record<string, unknown>,
): Promise<unknown> {
  const creds = sdCreds();
  const payload = { ...data };
  // SalesDrive /api/order/update/ expects numeric statusId; string `status` is silently ignored.
  if (typeof payload.status === 'string' && payload.statusId == null) {
    const id = await resolveStatusIdByName(payload.status);
    if (id != null) {
      payload.statusId = id;
      delete payload.status;
    }
  }
  // rejectionReason is a select field — API expects option value (number), not label text.
  // Unresolved strings are silently ignored by SD; drop them rather than fake success.
  if (typeof payload.rejectionReason === 'string') {
    const id = await resolveRejectionReasonIdByName(payload.rejectionReason);
    if (id != null) payload.rejectionReason = id;
    else delete payload.rejectionReason;
  }
  return jsonFetch(`${creds.baseUrl}/api/order/update/`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      id: orderId,
      ...(creds.formId ? { formId: Number(creds.formId) || creds.formId } : {}),
      data: payload,
    }),
    dryLabel: 'salesdrive.updateRequest',
  });
}

/** Append a note in «Комунікації» — does not overwrite the Comment field. */
export async function addNote(orderId: string | number, note: string): Promise<unknown> {
  return jsonFetch(`${sdCreds().baseUrl}/api/order/note/`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ orderId: Number(orderId) || orderId, note }),
    dryLabel: 'salesdrive.addNote',
  });
}

export type SdProductUpsert = {
  id: string;
  sku: string;
  name: string;
  costPerItem?: number;
  /** Best-effort; SalesDrive product-handler often ignores category. */
  category?: { id: number; name: string };
};

/** Create/update products in SD catalog. Uses /product-handler/ ( /api/product/update/ returns CSRF 403 ). */
export async function upsertProducts(products: SdProductUpsert[]): Promise<unknown> {
  const creds = sdCreds();
  return jsonFetch(`${creds.baseUrl}/product-handler/`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      action: 'update',
      ...(creds.formId ? { formId: Number(creds.formId) || creds.formId } : {}),
      product: products,
    }),
    dryLabel: 'salesdrive.upsertProducts',
  });
}

/** Remove products from SD catalog by id (we use CLIENT-* internal SKU as id). */
export async function deleteProducts(ids: string[]): Promise<unknown> {
  if (!ids.length) return { skipped: true };
  const creds = sdCreds();
  return jsonFetch(`${creds.baseUrl}/product-handler/`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      action: 'delete',
      ...(creds.formId ? { formId: Number(creds.formId) || creds.formId } : {}),
      product: ids.map((id) => ({ id })),
    }),
    dryLabel: 'salesdrive.deleteProducts',
  });
}

export function extractSdOrderId(result: SdCreateResult): string | null {
  if (result.data?.orderId != null) return String(result.data.orderId);
  if (result.orderId != null) return String(result.orderId);
  if (result.dryRun) return `dry-${Date.now()}`;
  return null;
}

/** Fetch one SD request (webhook payloads are often sparse — no products). */
export async function getRequest(orderId: string | number): Promise<Record<string, unknown> | null> {
  const creds = sdCreds();
  const formParam = creds.formId ? `formId=${encodeURIComponent(creds.formId)}&` : '';
  // Prefer filter by id when supported; fall back to recent pages scan.
  const tryUrls = [
    `${creds.baseUrl}/api/order/list/?${formParam}filter[id]=${encodeURIComponent(String(orderId))}&page=1&limit=1`,
    `${creds.baseUrl}/api/order/list/?${formParam}page=1&limit=100`,
  ];
  for (const url of tryUrls) {
    try {
      const res = (await jsonFetch(url, {
        headers: headers(),
        dryLabel: 'salesdrive.getRequest',
      })) as { data?: Array<Record<string, unknown>> };
      const rows = res.data || [];
      const hit = rows.find((r) => String(r.id) === String(orderId));
      if (hit) return hit;
      // filter URL returned something else — try next
      if (url.includes('filter[id]') && rows.length && String(rows[0].id) !== String(orderId)) {
        continue;
      }
    } catch {
      /* try next */
    }
  }
  return null;
}

const statusMapCacheByAccount = new Map<number, Map<number, string>>();
const rejectionReasonCacheByAccount = new Map<number, Map<number, string>>();

function normSdStatus(s: string): string {
  return s.replace(/^✅\s*/, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

type SdSelectOption = {
  value?: number;
  text?: string;
  active?: number | boolean;
};

type SdListMeta = {
  meta?: {
    fields?: {
      statusId?: { options?: SdSelectOption[] };
      rejectionReason?: { options?: SdSelectOption[] };
    };
  };
};

/** Skip inactive / empty / numeric-only labels (SD junk like text:"1593"). */
function isUsableSdOption(opt: SdSelectOption): opt is SdSelectOption & { value: number; text: string } {
  if (opt.value == null) return false;
  if (opt.active === 0 || opt.active === false) return false;
  const text = String(opt.text ?? '').trim();
  if (!text) return false;
  if (/^\d+$/.test(text)) return false;
  return true;
}

async function fetchOrderListMeta(): Promise<SdListMeta> {
  const creds = sdCreds();
  const formParam = creds.formId ? `formId=${encodeURIComponent(creds.formId)}&` : '';
  return jsonFetch(`${creds.baseUrl}/api/order/list/?${formParam}page=1&limit=1`, {
    headers: headers(),
    dryLabel: 'salesdrive.listMeta',
  }) as Promise<SdListMeta>;
}

/** Fetch statusId → text map from SD order list meta (real SD webhooks send numeric statusId). */
export async function listStatuses(): Promise<Map<number, string>> {
  const accountId = accountIdForCache();
  const res = await fetchOrderListMeta();
  const map = new Map<number, string>();
  for (const opt of res?.meta?.fields?.statusId?.options || []) {
    if (opt.value != null && opt.text) map.set(Number(opt.value), String(opt.text));
  }
  statusMapCacheByAccount.set(accountId, map);
  const reasons = new Map<number, string>();
  for (const opt of res?.meta?.fields?.rejectionReason?.options || []) {
    if (!isUsableSdOption(opt)) continue;
    reasons.set(Number(opt.value), String(opt.text).trim());
  }
  rejectionReasonCacheByAccount.set(accountId, reasons);
  return map;
}

/** Last rejectionReason options from listStatuses() / meta fetch (empty if never loaded). */
export function getRejectionReasonCache(): Map<number, string> {
  const accountId = accountIdForCache();
  return rejectionReasonCacheByAccount.get(accountId) ?? new Map();
}

export async function resolveStatusNameById(id: number): Promise<string> {
  const accountId = accountIdForCache();
  let cache = statusMapCacheByAccount.get(accountId);
  if (!cache || !cache.has(id)) {
    try {
      await listStatuses();
      cache = statusMapCacheByAccount.get(accountId);
    } catch {
      return '';
    }
  }
  return cache?.get(id) || '';
}

export async function resolveStatusIdByName(name: string): Promise<number | null> {
  const want = normSdStatus(name);
  if (!want) return null;
  const accountId = accountIdForCache();
  const find = (): number | null => {
    const cache = statusMapCacheByAccount.get(accountId);
    if (!cache) return null;
    for (const [id, text] of cache.entries()) {
      if (normSdStatus(text) === want) return id;
    }
    return null;
  };
  let hit = find();
  if (hit != null) return hit;
  try {
    await listStatuses();
  } catch {
    return null;
  }
  hit = find();
  return hit;
}

export async function resolveRejectionReasonIdByName(name: string): Promise<number | null> {
  const want = normSdStatus(name);
  if (!want) return null;
  const accountId = accountIdForCache();
  const find = (): number | null => {
    const cache = rejectionReasonCacheByAccount.get(accountId);
    if (!cache) return null;
    for (const [id, text] of cache.entries()) {
      if (normSdStatus(text) === want) return id;
    }
    return null;
  };
  let hit = find();
  if (hit != null) return hit;
  try {
    await listStatuses();
  } catch {
    return null;
  }
  hit = find();
  return hit;
}
