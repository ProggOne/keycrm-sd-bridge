import { tryAccount } from '../account-context.js';
import { cfg } from '../config.js';
import { jsonFetch } from './http.js';

function kc() {
  const a = tryAccount();
  if (a) return a.keycrm;
  // Tests/scripts in DRY_RUN may call without ALS; production hooks always set context.
  if (cfg.dryRun) return cfg.keycrm;
  throw new Error('account context missing');
}

function headers(): HeadersInit {
  return {
    Authorization: `Bearer ${kc().apiKey}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

export type KeycrmCard = {
  id: number;
  title?: string;
  status_id?: number;
  pipeline_id?: number;
  manager_id?: number | null;
  contact?: { full_name?: string; phone?: string };
  products?: Array<{ name?: string; sku?: string; price?: number; quantity?: number; id?: number }>;
  [key: string]: unknown;
};

export type KeycrmOffer = {
  id: number;
  product_id?: number;
  sku?: string | null;
  name?: string | null;
  price?: number;
  is_archived?: boolean;
  properties?: Array<{ name?: string; value?: string }>;
};

export type KeycrmProduct = {
  id: number;
  name: string;
  sku?: string | null;
  price?: number;
  min_price?: number;
  category_id?: number | null;
  has_offers?: boolean;
  offers?: KeycrmOffer[];
};

export async function getPipelineCard(cardId: string | number): Promise<KeycrmCard> {
  // Bare GET omits nested contact/products → empty SD leads.
  // Do NOT include `source` — KeyCRM rejects it (400); scalar source_id is already on the card.
  const q = 'include=contact,contact.client,products,products.offer,status';
  return jsonFetch(`${kc().baseUrl}/pipelines/cards/${cardId}?${q}`, {
    headers: headers(),
    dryLabel: 'keycrm.getPipelineCard',
  });
}

export async function createPipelineCard(body: Record<string, unknown>): Promise<KeycrmCard> {
  return jsonFetch(`${kc().baseUrl}/pipelines/cards`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
    dryLabel: 'keycrm.createPipelineCard',
  });
}

export type KeycrmOrder = {
  id: number;
  status_id?: number;
  status?: { id?: number; name?: string } | string;
  buyer?: { full_name?: string; phone?: string };
  products?: Array<{ name?: string; sku?: string; price?: number; quantity?: number; id?: number }>;
  [key: string]: unknown;
};

export async function getOrder(orderId: string | number): Promise<KeycrmOrder> {
  // Bare GET often omits nested products — same include pattern as pipeline cards.
  const q = 'include=products,products.offer,status';
  return jsonFetch(`${kc().baseUrl}/order/${orderId}?${q}`, {
    headers: headers(),
    dryLabel: 'keycrm.getOrder',
  });
}

export async function updatePipelineCard(
  cardId: string | number,
  body: Record<string, unknown>,
): Promise<unknown> {
  return jsonFetch(`${kc().baseUrl}/pipelines/cards/${cardId}`, {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify(body),
    dryLabel: 'keycrm.updatePipelineCard',
  });
}

export async function createOrder(body: Record<string, unknown>): Promise<{ id: number }> {
  return jsonFetch(`${kc().baseUrl}/order`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
    dryLabel: 'keycrm.createOrder',
  });
}

export async function updateOrder(
  orderId: string | number,
  body: Record<string, unknown>,
): Promise<unknown> {
  return jsonFetch(`${kc().baseUrl}/order/${orderId}`, {
    method: 'PUT',
    headers: headers(),
    body: JSON.stringify(body),
    dryLabel: 'keycrm.updateOrder',
  });
}

export async function listProducts(page = 1, limit = 50): Promise<{
  data: KeycrmProduct[];
  next_page_url?: string | null;
  last_page?: number;
  meta?: { last_page?: number; current_page?: number };
}> {
  return jsonFetch(`${kc().baseUrl}/products?page=${page}&limit=${limit}`, {
    headers: headers(),
    dryLabel: 'keycrm.listProducts',
  });
}

/** Paginated offers (variants). Product list omits nested offers. */
export async function listOffers(page = 1, limit = 50): Promise<{
  data: KeycrmOffer[];
  last_page?: number;
  meta?: { last_page?: number; current_page?: number };
}> {
  return jsonFetch(`${kc().baseUrl}/offers?page=${page}&limit=${limit}`, {
    headers: headers(),
    dryLabel: 'keycrm.listOffers',
  });
}

export async function listPipelines(): Promise<{ data: Array<{ id: number; title: string }> }> {
  return jsonFetch(`${kc().baseUrl}/pipelines?limit=50`, {
    headers: headers(),
    dryLabel: 'keycrm.listPipelines',
  });
}

export async function listPipelineStatuses(pipelineId: string | number): Promise<{
  data: Array<{ id: number; title: string; alias?: string; is_final?: boolean }>;
}> {
  return jsonFetch(`${kc().baseUrl}/pipelines/${pipelineId}/statuses?limit=100`, {
    headers: headers(),
    dryLabel: 'keycrm.listPipelineStatuses',
  });
}

export async function listOrderStatuses(): Promise<{
  data: Array<{ id: number; name: string; alias?: string }>;
}> {
  return jsonFetch(`${kc().baseUrl}/order/status?limit=100`, {
    headers: headers(),
    dryLabel: 'keycrm.listOrderStatuses',
  });
}

export type KeycrmSource = { id: number; name: string };

/** All KeyCRM order/lead sources (GET /order/source, paginated). */
export async function listOrderSources(): Promise<KeycrmSource[]> {
  const out: KeycrmSource[] = [];
  let page = 1;
  for (;;) {
    const res = await jsonFetch<{
      data?: Array<{ id?: number; name?: string }>;
      meta?: { last_page?: number; current_page?: number };
    }>(`${kc().baseUrl}/order/source?page=${page}&limit=50`, {
      headers: headers(),
      dryLabel: 'keycrm.listOrderSources',
    });
    const batch = Array.isArray(res.data) ? res.data : [];
    for (const s of batch) {
      if (s?.id == null) continue;
      out.push({ id: Number(s.id), name: String(s.name || '').trim() });
    }
    const last = res.meta?.last_page ?? page;
    if (page >= last || batch.length === 0) break;
    page += 1;
  }
  return out;
}

export function orderUrl(orderId: string | number): string {
  return `${kc().appBaseUrl}/app/orders/view/${orderId}`;
}
