import {
  listOrderStatuses,
  listPipelineStatuses,
  listPipelines,
} from '../clients/keycrm.js';
import * as salesdrive from '../clients/salesdrive.js';
import { getDb, getSetting, logEvent, setSetting } from '../db.js';
import { assertTenantId } from '../password.js';

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function ensureStatusCatalogTables(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS keycrm_pipeline_statuses (
      tenant_id INTEGER NOT NULL,
      id INTEGER NOT NULL,
      title TEXT NOT NULL,
      alias TEXT,
      is_final INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (tenant_id, id)
    );
    CREATE TABLE IF NOT EXISTS keycrm_order_statuses (
      tenant_id INTEGER NOT NULL,
      id INTEGER NOT NULL,
      name TEXT NOT NULL,
      alias TEXT,
      PRIMARY KEY (tenant_id, id)
    );
    CREATE TABLE IF NOT EXISTS salesdrive_statuses (
      tenant_id INTEGER NOT NULL,
      id INTEGER NOT NULL,
      name TEXT NOT NULL,
      PRIMARY KEY (tenant_id, id)
    );
    CREATE TABLE IF NOT EXISTS salesdrive_rejection_reasons (
      tenant_id INTEGER NOT NULL,
      id INTEGER NOT NULL,
      name TEXT NOT NULL,
      PRIMARY KEY (tenant_id, id)
    );
  `);
}

/** Pull SalesDrive statusId + rejectionReason options into local cache. */
export async function refreshSalesdriveStatuses(
  tenantId: number,
): Promise<{ count: number; reasonCount: number }> {
  const tid = assertTenantId(tenantId);
  ensureStatusCatalogTables();
  const map = await salesdrive.listStatuses();
  const reasons = salesdrive.getRejectionReasonCache();
  const db = getDb();
  db.prepare('DELETE FROM salesdrive_statuses WHERE tenant_id = ?').run(tid);
  db.prepare('DELETE FROM salesdrive_rejection_reasons WHERE tenant_id = ?').run(tid);
  const upsert = db.prepare(
    `INSERT INTO salesdrive_statuses (tenant_id, id, name) VALUES (?, ?, ?)
     ON CONFLICT(tenant_id, id) DO UPDATE SET name=excluded.name`,
  );
  for (const [id, name] of map) {
    upsert.run(tid, id, name);
  }
  const upsertReason = db.prepare(
    `INSERT INTO salesdrive_rejection_reasons (tenant_id, id, name) VALUES (?, ?, ?)
     ON CONFLICT(tenant_id, id) DO UPDATE SET name=excluded.name`,
  );
  for (const [id, name] of reasons) {
    upsertReason.run(tid, id, name);
  }
  logEvent({
    tenantId: tid,
    direction: 'salesdrive→local',
    entity: 'statuses',
    entityId: null,
    operation: 'refresh',
    result: 'ok',
    detail: `sdStatuses=${map.size}; sdReasons=${reasons.size}`,
  });
  return { count: map.size, reasonCount: reasons.size };
}

export function listCachedSalesdriveStatuses(
  tenantId: number,
): Array<{ id: number; name: string }> {
  const tid = assertTenantId(tenantId);
  ensureStatusCatalogTables();
  return getDb()
    .prepare(
      'SELECT id, name FROM salesdrive_statuses WHERE tenant_id = ? ORDER BY name COLLATE NOCASE',
    )
    .all(tid) as Array<{ id: number; name: string }>;
}

export function listCachedSalesdriveRejectionReasons(
  tenantId: number,
): Array<{ id: number; name: string }> {
  const tid = assertTenantId(tenantId);
  ensureStatusCatalogTables();
  // id order ≈ SD form option order (not A–Z).
  return getDb()
    .prepare(
      'SELECT id, name FROM salesdrive_rejection_reasons WHERE tenant_id = ? ORDER BY id',
    )
    .all(tid) as Array<{ id: number; name: string }>;
}

export function listCachedPipelineStatuses(tenantId: number): Array<{
  id: number;
  title: string;
  alias: string | null;
}> {
  const tid = assertTenantId(tenantId);
  ensureStatusCatalogTables();
  return getDb()
    .prepare(
      'SELECT id, title, alias FROM keycrm_pipeline_statuses WHERE tenant_id = ? ORDER BY id',
    )
    .all(tid) as Array<{ id: number; title: string; alias: string | null }>;
}

export function listCachedOrderStatuses(tenantId: number): Array<{
  id: number;
  name: string;
  alias: string | null;
}> {
  const tid = assertTenantId(tenantId);
  ensureStatusCatalogTables();
  return getDb()
    .prepare(
      'SELECT id, name, alias FROM keycrm_order_statuses WHERE tenant_id = ? ORDER BY id',
    )
    .all(tid) as Array<{ id: number; name: string; alias: string | null }>;
}

/**
 * KeyCRM reserved order statuses often keep English API `name` (= alias).
 * Human labels for admin UI; mapping/webhooks still use the real `name`.
 */
const ORDER_STATUS_DISPLAY: Record<string, string> = {
  new: 'Новий',
  delivered_to_delivery: 'Передано в доставку',
  completed: 'Виконано',
  underbid: 'Недозвон',
  not_available: 'Немає в наявності',
  bought_elsewhere: 'Купив в іншому місці',
  did_not_arrange_price: 'Не домовились про ціну',
  canceled: 'Скасовано',
  cancelled: 'Скасовано',
};

/** Extra map-row spellings that should match a catalog `name`. */
const ORDER_STATUS_MAP_ALIASES: Record<string, string[]> = {
  new: ['новый', 'новий'],
  delivered_to_delivery: ['передан в доставку', 'передано в доставку'],
  completed: ['выполнен', 'виконано'],
  underbid: ['недозвон'],
  not_available: ['нет в наличии', 'немає в наявності'],
  bought_elsewhere: ['купил в другом месте', 'купив в іншому місці'],
  did_not_arrange_price: ['не домовились про ціну'],
  canceled: ['скасовано', 'cancelled'],
};

export function displayOrderStatusName(name: string): string {
  const key = name.trim();
  return ORDER_STATUS_DISPLAY[key] || ORDER_STATUS_DISPLAY[key.toLowerCase()] || name;
}

export function orderStatusLookupKeys(name: string, alias?: string | null): string[] {
  const keys = new Set<string>();
  const add = (s: string | null | undefined) => {
    const v = (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (v) keys.add(v);
  };
  add(name);
  add(alias);
  add(ORDER_STATUS_DISPLAY[name]);
  add(ORDER_STATUS_DISPLAY[name.toLowerCase()]);
  for (const a of ORDER_STATUS_MAP_ALIASES[name] || ORDER_STATUS_MAP_ALIASES[name.toLowerCase()] || []) {
    add(a);
  }
  return [...keys];
}

/** Refresh KeyCRM + SalesDrive status catalogs used by admin maps UI. */
export async function refreshAllStatusCatalogs(tenantId: number): Promise<{
  pipelineId: number | null;
  pipelineMatched: number;
  orderMatched: number;
  unmatchedPipeline: string[];
  unmatchedOrder: string[];
  sdCount: number;
}> {
  const tid = assertTenantId(tenantId);
  const kc = await refreshKeycrmStatusIds(tid);
  const { count: sdCount } = await refreshSalesdriveStatuses(tid);
  if (sdCount <= 0) {
    throw new Error('SalesDrive повернув порожній список статусів');
  }
  return { ...kc, sdCount };
}

/** Pull KeyCRM status IDs and attach them to existing name-based maps. */
export async function refreshKeycrmStatusIds(tenantId: number): Promise<{
  pipelineId: number | null;
  pipelineMatched: number;
  orderMatched: number;
  unmatchedPipeline: string[];
  unmatchedOrder: string[];
}> {
  const tid = assertTenantId(tenantId);
  const preferred = getSetting(tid, 'keycrm_pipeline_name', 'Загальний канбан');
  const pipes = await listPipelines();
  const pipeline =
    pipes.data.find((p) => norm(p.title) === norm(preferred)) ||
    pipes.data.find((p) => norm(p.title).includes('канбан')) ||
    null;

  if (!pipeline) {
    logEvent({
      tenantId: tid,
      direction: 'keycrm→local',
      entity: 'statuses',
      entityId: null,
      operation: 'refresh',
      result: 'manual',
      detail: `pipeline not found: ${preferred}`,
    });
    return {
      pipelineId: null,
      pipelineMatched: 0,
      orderMatched: 0,
      unmatchedPipeline: [],
      unmatchedOrder: [],
    };
  }

  setSetting(tid, 'keycrm_pipeline_id', String(pipeline.id));

  const db = getDb();
  ensureStatusCatalogTables();

  const pipeStatuses = await listPipelineStatuses(pipeline.id);
  const upsertPipe = db.prepare(
    `INSERT INTO keycrm_pipeline_statuses (tenant_id, id, title, alias, is_final) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(tenant_id, id) DO UPDATE SET title=excluded.title, alias=excluded.alias, is_final=excluded.is_final`,
  );
  db.prepare('DELETE FROM keycrm_pipeline_statuses WHERE tenant_id = ?').run(tid);
  for (const s of pipeStatuses.data || []) {
    upsertPipe.run(tid, s.id, s.title, s.alias ?? null, s.is_final ? 1 : 0);
  }

  // Match map rows by title (and a few aliases used in UI).
  const aliases: Record<string, string[]> = {
    'Нові задачі': ['new'],
    'Оформлення замовлення': ['oformlennya_zamovlennya'],
    'Недозв (Спроба 1)': ['nedozv_sproba_1'],
    Думає: ['dumaje'],
    'Очікуємо оплату': ['ocikujemo_oplatu'],
    Виконано: ['vikonano', 'successful'],
  };

  let pipelineMatched = 0;
  const unmatchedPipeline: string[] = [];
  const maps = db
    .prepare('SELECT id, keycrm_status FROM status_map_pipeline WHERE tenant_id = ?')
    .all(tid) as Array<{ id: number; keycrm_status: string }>;
  const update = db.prepare(
    'UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE id = ? AND tenant_id = ?',
  );
  for (const row of maps) {
    const byTitle = (pipeStatuses.data || []).find((s) => norm(s.title) === norm(row.keycrm_status));
    const aliasList = aliases[row.keycrm_status] || [];
    const byAlias = (pipeStatuses.data || []).find((s) =>
      aliasList.includes(String(s.alias || '').toLowerCase()),
    );
    const hit = byTitle || byAlias;
    if (hit) {
      update.run(hit.id, row.id, tid);
      pipelineMatched += 1;
    } else {
      unmatchedPipeline.push(row.keycrm_status);
    }
  }

  const orderStatuses = await listOrderStatuses();
  db.prepare('DELETE FROM keycrm_order_statuses WHERE tenant_id = ?').run(tid);
  const upsertOrder = db.prepare(
    `INSERT INTO keycrm_order_statuses (tenant_id, id, name, alias) VALUES (?, ?, ?, ?)
     ON CONFLICT(tenant_id, id) DO UPDATE SET name=excluded.name, alias=excluded.alias`,
  );
  for (const s of orderStatuses.data || []) {
    upsertOrder.run(tid, s.id, s.name, s.alias ?? null);
  }

  const orderNameMap: Record<string, string[]> = {
    Новый: ['new'],
    'Очікування оплати': ['очікування оплати', 'ocikuvannya_oplati'],
    Сплачено: ['сплачено', 'splaceno'],
    Ремонт: ['ремонт', 'remont'],
    Переробка: ['переробка', 'pererobka'],
    'Передан в Доставку': ['delivered_to_delivery'],
    'В дорозі (Нова Пошта)': ['в дорозі (нова пошта)', 'v_dorozi_nova_posta'],
    'На відділенні': ['на відділенні', 'na_viddilenni'],
    Выполнен: ['completed'],
  };

  let orderMatched = 0;
  const unmatchedOrder: string[] = [];
  const orderMaps = db
    .prepare('SELECT id, keycrm_status FROM status_map_order WHERE tenant_id = ?')
    .all(tid) as Array<{ id: number; keycrm_status: string }>;
  const updateOrder = db.prepare(
    'UPDATE status_map_order SET keycrm_status_id = ? WHERE id = ? AND tenant_id = ?',
  );
  for (const row of orderMaps) {
    const candidates = [row.keycrm_status, ...(orderNameMap[row.keycrm_status] || [])].map(norm);
    const hit = (orderStatuses.data || []).find((s) => {
      const n = norm(s.name);
      const a = norm(s.alias || '');
      return candidates.includes(n) || candidates.includes(a);
    });
    if (hit) {
      updateOrder.run(hit.id, row.id, tid);
      orderMatched += 1;
    } else {
      unmatchedOrder.push(row.keycrm_status);
    }
  }

  logEvent({
    tenantId: tid,
    direction: 'keycrm→local',
    entity: 'statuses',
    entityId: String(pipeline.id),
    operation: 'refresh',
    result: 'ok',
    detail: `pipelineMatched=${pipelineMatched} orderMatched=${orderMatched} unmatchedPipe=${unmatchedPipeline.length} unmatchedOrd=${unmatchedOrder.length}`,
  });

  return {
    pipelineId: pipeline.id,
    pipelineMatched,
    orderMatched,
    unmatchedPipeline,
    unmatchedOrder,
  };
}

export function resolvePipelineStatusId(
  tenantId: number,
  keycrmStatusName: string,
): number | null {
  const tid = assertTenantId(tenantId);
  const row = getDb()
    .prepare(
      'SELECT keycrm_status_id FROM status_map_pipeline WHERE tenant_id = ? AND keycrm_status = ?',
    )
    .get(tid, keycrmStatusName) as { keycrm_status_id: number | null } | undefined;
  return row?.keycrm_status_id ?? null;
}

export function resolveOrderStatusId(
  tenantId: number,
  keycrmStatusName: string,
): number | null {
  const tid = assertTenantId(tenantId);
  const row = getDb()
    .prepare(
      'SELECT keycrm_status_id FROM status_map_order WHERE tenant_id = ? AND keycrm_status = ?',
    )
    .get(tid, keycrmStatusName) as { keycrm_status_id: number | null } | undefined;
  return row?.keycrm_status_id ?? null;
}

/** Real KeyCRM webhooks send status_id, not status_name. */
export function resolvePipelineStatusNameById(
  tenantId: number,
  statusId: number | string,
): string | null {
  const tid = assertTenantId(tenantId);
  const id = Number(statusId);
  if (!Number.isFinite(id)) return null;
  const mapped = getDb()
    .prepare(
      'SELECT keycrm_status FROM status_map_pipeline WHERE tenant_id = ? AND keycrm_status_id = ?',
    )
    .get(tid, id) as { keycrm_status: string } | undefined;
  if (mapped?.keycrm_status) return mapped.keycrm_status;
  const catalog = getDb()
    .prepare('SELECT title FROM keycrm_pipeline_statuses WHERE tenant_id = ? AND id = ?')
    .get(tid, id) as { title: string } | undefined;
  return catalog?.title ?? null;
}

export function resolveOrderStatusNameById(
  tenantId: number,
  statusId: number | string,
): string | null {
  const tid = assertTenantId(tenantId);
  const id = Number(statusId);
  if (!Number.isFinite(id)) return null;
  const mapped = getDb()
    .prepare(
      'SELECT keycrm_status FROM status_map_order WHERE tenant_id = ? AND keycrm_status_id = ?',
    )
    .get(tid, id) as { keycrm_status: string } | undefined;
  if (mapped?.keycrm_status) return mapped.keycrm_status;
  const catalog = getDb()
    .prepare('SELECT name FROM keycrm_order_statuses WHERE tenant_id = ? AND id = ?')
    .get(tid, id) as { name: string } | undefined;
  return catalog?.name ?? null;
}
