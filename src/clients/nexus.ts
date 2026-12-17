import { tryAccount } from '../account-context.js';
import { jsonFetch } from './http.js';

function nexusCreds() {
  const a = tryAccount();
  if (!a?.nexus?.apiToken) throw new Error('nexus account context missing');
  return a.nexus;
}

function headers(): HeadersInit {
  return {
    Authorization: `Bearer ${nexusCreds().apiToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

export type NexusCustomer = {
  name?: string;
  phone?: string;
  email?: string;
};

export type NexusDelivery = {
  /** All Nexus types are Nova Poshta: branch/postomat → відділення; courier → адреса. */
  type?: 'branch' | 'postomat' | 'courier' | string;
  cityRef?: string;
  cityName?: string;
  warehouseRef?: string;
  warehouseName?: string;
  /** Courier street address (when type=courier). */
  address?: string;
  comment?: string;
};

export type NexusItem = {
  id?: string;
  title?: string;
  sku?: string;
  price?: number;
  quantity?: number;
  sum?: number;
  productUrl?: string;
  /** Optional purchase cost (собівартість); not sell price. */
  cost?: number;
  margin?: number;
  marginTotal?: number;
};

export type NexusOrder = {
  id: string;
  number?: string;
  createdAt?: string;
  updatedAt?: string;
  status?: string;
  paymentMethod?: string;
  paymentStatus?: string;
  /** When paymentStatus last changed (ISO); used for SD paymentDate when paid. */
  paymentUpdatedAt?: string;
  amount?: number;
  currency?: string;
  managerNote?: string;
  ttn?: string | null;
  ttnStatus?: string | null;
  customer?: NexusCustomer;
  delivery?: NexusDelivery;
  items?: NexusItem[];
};

export type NexusDimensionsCm = {
  length?: number;
  width?: number;
  height?: number;
};

export type NexusProduct = {
  id?: string;
  sku?: string;
  title?: string;
  name?: string;
  category?: string;
  price?: number;
  cost?: number;
  available?: boolean;
  url?: string;
  image?: string;
  /** Full HTML description from catalog API. */
  description?: string;
  /** Same description without HTML tags. Prefer for SD. */
  descriptionText?: string;
  /** Weight in kg (feed / description / default). */
  weightKg?: number;
  weightSource?: 'feed' | 'description' | 'default' | string;
  /** Outer package size in cm. */
  dimensionsCm?: NexusDimensionsCm;
  dimensionsSource?: 'feed' | 'description' | 'default' | string;
  createdAt?: string;
  [key: string]: unknown;
};

function baseUrl(): string {
  return nexusCreds().baseUrl.replace(/\/$/, '');
}

export async function listOrders(params: {
  since?: string;
  limit?: number;
  paymentStatus?: string;
  status?: string;
} = {}): Promise<NexusOrder[]> {
  const q = new URLSearchParams();
  if (params.since) q.set('since', params.since);
  if (params.limit != null) q.set('limit', String(params.limit));
  if (params.paymentStatus) q.set('paymentStatus', params.paymentStatus);
  if (params.status) q.set('status', params.status);
  const qs = q.toString();
  const url = `${baseUrl()}/orders${qs ? `?${qs}` : ''}`;
  const res = await jsonFetch<NexusOrder[] | { data?: NexusOrder[]; orders?: NexusOrder[] }>(url, {
    headers: headers(),
    dryLabel: 'nexus.listOrders',
  });
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.orders)) return res.orders;
  return [];
}

export async function getOrder(id: string): Promise<NexusOrder> {
  const res = await jsonFetch<NexusOrder | { order?: NexusOrder; data?: NexusOrder }>(
    `${baseUrl()}/orders/${encodeURIComponent(id)}`,
    {
      headers: headers(),
      dryLabel: 'nexus.getOrder',
    },
  );
  if (res && typeof res === 'object' && 'id' in res && (res as NexusOrder).id) {
    return res as NexusOrder;
  }
  const wrapped = res as { order?: NexusOrder; data?: NexusOrder };
  if (wrapped?.order?.id) return wrapped.order;
  if (wrapped?.data?.id) return wrapped.data;
  throw new Error(`nexus.getOrder: unexpected payload for ${id}`);
}

export async function patchTtn(
  id: string,
  body: { ttn: string; ttnStatus?: string; managerNote?: string },
): Promise<unknown> {
  return jsonFetch(`${baseUrl()}/orders/${encodeURIComponent(id)}/ttn`, {
    method: 'PATCH',
    headers: headers(),
    body: JSON.stringify(body),
    dryLabel: 'nexus.patchTtn',
  });
}

type NexusProductsPage = {
  total?: number;
  offset?: number;
  products?: NexusProduct[];
  data?: NexusProduct[];
};

/** Paginated catalog (~6920). Uses limit/offset until exhausted. */
export async function listProducts(pageSize = 200): Promise<NexusProduct[]> {
  const out: NexusProduct[] = [];
  let offset = 0;
  const limit = Math.max(1, Math.min(pageSize, 500));
  for (;;) {
    const q = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    const res = await jsonFetch<NexusProduct[] | NexusProductsPage>(`${baseUrl()}/products?${q}`, {
      headers: headers(),
      dryLabel: 'nexus.listProducts',
    });
    let batch: NexusProduct[] = [];
    let total: number | undefined;
    if (Array.isArray(res)) {
      batch = res;
    } else {
      batch = Array.isArray(res?.products) ? res.products : Array.isArray(res?.data) ? res.data : [];
      total = typeof res?.total === 'number' ? res.total : undefined;
    }
    out.push(...batch);
    if (!batch.length) break;
    offset += batch.length;
    if (total != null && offset >= total) break;
    if (batch.length < limit) break;
  }
  return out;
}
