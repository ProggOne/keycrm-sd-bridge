import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';
import { assertTenantId, hashPassword, randomSecret } from './password.js';

export type LinkRow = {
  id: number;
  tenant_id: number;
  salesdrive_request_id: string;
  keycrm_pipeline_card_id: string | null;
  keycrm_order_id: string | null;
  products_fp?: string | null;
  updated_at: string;
};

let db: DatabaseSync;

export function getDb(): DatabaseSync {
  if (!db) throw new Error('db not initialized');
  return db;
}

function tableExists(name: string): boolean {
  const row = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name = ?`)
    .get(name) as { name: string } | undefined;
  return Boolean(row);
}

function tableHasColumn(table: string, col: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return cols.some((c) => c.name === col);
}

export function initDb(dbPath = cfg.dbPath): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      login TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      keycrm_api_key TEXT NOT NULL DEFAULT '',
      keycrm_base_url TEXT NOT NULL DEFAULT '',
      keycrm_app_base_url TEXT NOT NULL DEFAULT '',
      salesdrive_base_url TEXT NOT NULL DEFAULT '',
      salesdrive_api_key TEXT NOT NULL DEFAULT '',
      salesdrive_form_id TEXT NOT NULL DEFAULT '17',
      webhook_secret TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  migrateLegacySchema();
  ensureTenantTables();
  ensureProductsColumns();
  seedBootstrapAccount();
  return db;
}

/** Offer parent + KC category for lasting catalog sync (not one-shot fixes). */
function ensureProductsColumns(): void {
  if (!tableExists('products')) return;
  if (!tableHasColumn('products', 'keycrm_parent_id')) {
    db.exec('ALTER TABLE products ADD COLUMN keycrm_parent_id TEXT');
  }
  if (!tableHasColumn('products', 'category_id')) {
    db.exec('ALTER TABLE products ADD COLUMN category_id INTEGER');
  }
}

/** Rebuild legacy single-tenant tables to include tenant_id + composite uniques. */
function migrateLegacySchema(): void {
  if (!tableExists('links')) return;
  if (tableHasColumn('links', 'tenant_id')) return;

  db.exec('BEGIN');
  try {
    // links
    db.exec(`
      CREATE TABLE links_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL,
        salesdrive_request_id TEXT NOT NULL,
        keycrm_pipeline_card_id TEXT,
        keycrm_order_id TEXT,
        products_fp TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_id, salesdrive_request_id),
        UNIQUE (tenant_id, keycrm_pipeline_card_id),
        UNIQUE (tenant_id, keycrm_order_id)
      );
    `);
    const linkCols = db.prepare('PRAGMA table_info(links)').all() as Array<{ name: string }>;
    const hasFp = linkCols.some((c) => c.name === 'products_fp');
    db.exec(
      `INSERT INTO links_v2 (id, tenant_id, salesdrive_request_id, keycrm_pipeline_card_id, keycrm_order_id, products_fp, updated_at)
       SELECT id, 1, salesdrive_request_id, keycrm_pipeline_card_id, keycrm_order_id, ${hasFp ? 'products_fp' : 'NULL'}, updated_at FROM links`,
    );
    db.exec('DROP TABLE links');
    db.exec('ALTER TABLE links_v2 RENAME TO links');

    rebuildMapTable(
      'status_map_pipeline',
      `CREATE TABLE status_map_pipeline_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL,
        keycrm_status TEXT NOT NULL,
        salesdrive_status TEXT NOT NULL,
        creates_order INTEGER NOT NULL DEFAULT 0,
        keycrm_status_id INTEGER,
        salesdrive_reason TEXT,
        UNIQUE (tenant_id, keycrm_status)
      )`,
      `INSERT INTO status_map_pipeline_v2 (id, tenant_id, keycrm_status, salesdrive_status, creates_order, keycrm_status_id, salesdrive_reason)
       SELECT id, 1, keycrm_status, salesdrive_status, creates_order,
         ${tableHasColumn('status_map_pipeline', 'keycrm_status_id') ? 'keycrm_status_id' : 'NULL'},
         ${tableHasColumn('status_map_pipeline', 'salesdrive_reason') ? 'salesdrive_reason' : 'NULL'}
       FROM status_map_pipeline`,
    );

    rebuildMapTable(
      'status_map_order',
      `CREATE TABLE status_map_order_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL,
        keycrm_status TEXT NOT NULL,
        salesdrive_status TEXT NOT NULL,
        keycrm_status_id INTEGER,
        salesdrive_reason TEXT,
        UNIQUE (tenant_id, keycrm_status)
      )`,
      `INSERT INTO status_map_order_v2 (id, tenant_id, keycrm_status, salesdrive_status, keycrm_status_id, salesdrive_reason)
       SELECT id, 1, keycrm_status, salesdrive_status,
         ${tableHasColumn('status_map_order', 'keycrm_status_id') ? 'keycrm_status_id' : 'NULL'},
         ${tableHasColumn('status_map_order', 'salesdrive_reason') ? 'salesdrive_reason' : 'NULL'}
       FROM status_map_order`,
    );

    rebuildMapTable(
      'reject_reason_lead',
      `CREATE TABLE reject_reason_lead_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL,
        keycrm_reason TEXT NOT NULL,
        salesdrive_reason TEXT NOT NULL,
        UNIQUE (tenant_id, keycrm_reason)
      )`,
      `INSERT INTO reject_reason_lead_v2 (id, tenant_id, keycrm_reason, salesdrive_reason)
       SELECT id, 1, keycrm_reason, salesdrive_reason FROM reject_reason_lead`,
    );

    rebuildMapTable(
      'reject_reason_order',
      `CREATE TABLE reject_reason_order_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL,
        keycrm_reason TEXT NOT NULL,
        salesdrive_status TEXT NOT NULL,
        salesdrive_reason TEXT NOT NULL,
        UNIQUE (tenant_id, keycrm_reason)
      )`,
      `INSERT INTO reject_reason_order_v2 (id, tenant_id, keycrm_reason, salesdrive_status, salesdrive_reason)
       SELECT id, 1, keycrm_reason, salesdrive_status, salesdrive_reason FROM reject_reason_order`,
    );

    rebuildMapTable(
      'products',
      `CREATE TABLE products_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL,
        keycrm_product_id TEXT NOT NULL,
        name TEXT NOT NULL,
        original_sku TEXT,
        internal_sku TEXT NOT NULL,
        salesdrive_synced_at TEXT,
        updated_at TEXT NOT NULL,
        price REAL,
        UNIQUE (tenant_id, keycrm_product_id),
        UNIQUE (tenant_id, internal_sku)
      )`,
      `INSERT INTO products_v2 (id, tenant_id, keycrm_product_id, name, original_sku, internal_sku, salesdrive_synced_at, updated_at, price)
       SELECT id, 1, keycrm_product_id, name, original_sku, internal_sku, salesdrive_synced_at, updated_at,
         ${tableHasColumn('products', 'price') ? 'price' : 'NULL'} FROM products`,
    );

    if (tableExists('settings') && !tableHasColumn('settings', 'tenant_id')) {
      db.exec(`
        CREATE TABLE settings_v2 (
          tenant_id INTEGER NOT NULL,
          key TEXT NOT NULL,
          value TEXT NOT NULL,
          PRIMARY KEY (tenant_id, key)
        );
        INSERT INTO settings_v2 (tenant_id, key, value) SELECT 1, key, value FROM settings;
        DROP TABLE settings;
        ALTER TABLE settings_v2 RENAME TO settings;
      `);
    }

    if (tableExists('sync_events') && !tableHasColumn('sync_events', 'tenant_id')) {
      db.exec(`
        CREATE TABLE sync_events_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          direction TEXT NOT NULL,
          entity TEXT NOT NULL,
          entity_id TEXT,
          operation TEXT NOT NULL,
          result TEXT NOT NULL,
          detail TEXT
        );
        INSERT INTO sync_events_v2 (id, tenant_id, created_at, direction, entity, entity_id, operation, result, detail)
        SELECT id, 1, created_at, direction, entity, entity_id, operation, result, detail FROM sync_events;
        DROP TABLE sync_events;
        ALTER TABLE sync_events_v2 RENAME TO sync_events;
      `);
    }

    if (tableExists('import_runs') && !tableHasColumn('import_runs', 'tenant_id')) {
      db.exec(`
        CREATE TABLE import_runs_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL,
          started_at TEXT NOT NULL,
          finished_at TEXT,
          trigger TEXT NOT NULL,
          created_count INTEGER DEFAULT 0,
          updated_count INTEGER DEFAULT 0,
          skipped_count INTEGER DEFAULT 0,
          error_count INTEGER DEFAULT 0,
          detail TEXT
        );
        INSERT INTO import_runs_v2 (id, tenant_id, started_at, finished_at, trigger, created_count, updated_count, skipped_count, error_count, detail)
        SELECT id, 1, started_at, finished_at, trigger, created_count, updated_count, skipped_count, error_count, detail FROM import_runs;
        DROP TABLE import_runs;
        ALTER TABLE import_runs_v2 RENAME TO import_runs;
      `);
    }

    migrateCatalogTable('keycrm_pipeline_statuses', 'id, title, alias, is_final', true);
    migrateCatalogTable('keycrm_order_statuses', 'id, name, alias', false);
    migrateCatalogTable('salesdrive_statuses', 'id, name', false);
    migrateCatalogTable('salesdrive_rejection_reasons', 'id, name', false);

    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function rebuildMapTable(name: string, createSql: string, insertSql: string): void {
  if (!tableExists(name)) return;
  if (tableHasColumn(name, 'tenant_id')) return;
  db.exec(createSql);
  db.exec(insertSql);
  db.exec(`DROP TABLE ${name}`);
  db.exec(`ALTER TABLE ${name}_v2 RENAME TO ${name}`);
}

function migrateCatalogTable(name: string, cols: string, hasFinal: boolean): void {
  if (!tableExists(name)) return;
  if (tableHasColumn(name, 'tenant_id')) return;
  if (hasFinal) {
    db.exec(`
      CREATE TABLE ${name}_v2 (
        tenant_id INTEGER NOT NULL,
        id INTEGER NOT NULL,
        title TEXT NOT NULL,
        alias TEXT,
        is_final INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (tenant_id, id)
      );
      INSERT INTO ${name}_v2 (tenant_id, id, title, alias, is_final)
      SELECT 1, id, title, alias, is_final FROM ${name};
      DROP TABLE ${name};
      ALTER TABLE ${name}_v2 RENAME TO ${name};
    `);
  } else if (cols.includes('name') && cols.includes('alias')) {
    db.exec(`
      CREATE TABLE ${name}_v2 (
        tenant_id INTEGER NOT NULL,
        id INTEGER NOT NULL,
        name TEXT NOT NULL,
        alias TEXT,
        PRIMARY KEY (tenant_id, id)
      );
      INSERT INTO ${name}_v2 (tenant_id, id, name, alias)
      SELECT 1, id, name, alias FROM ${name};
      DROP TABLE ${name};
      ALTER TABLE ${name}_v2 RENAME TO ${name};
    `);
  } else {
    db.exec(`
      CREATE TABLE ${name}_v2 (
        tenant_id INTEGER NOT NULL,
        id INTEGER NOT NULL,
        name TEXT NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );
      INSERT INTO ${name}_v2 (tenant_id, id, name)
      SELECT 1, id, name FROM ${name};
      DROP TABLE ${name};
      ALTER TABLE ${name}_v2 RENAME TO ${name};
    `);
  }
}

function ensureTenantTables(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL,
      salesdrive_request_id TEXT NOT NULL,
      keycrm_pipeline_card_id TEXT,
      keycrm_order_id TEXT,
      products_fp TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE (tenant_id, salesdrive_request_id),
      UNIQUE (tenant_id, keycrm_pipeline_card_id),
      UNIQUE (tenant_id, keycrm_order_id)
    );

    CREATE TABLE IF NOT EXISTS status_map_pipeline (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL,
      keycrm_status TEXT NOT NULL,
      salesdrive_status TEXT NOT NULL,
      creates_order INTEGER NOT NULL DEFAULT 0,
      keycrm_status_id INTEGER,
      salesdrive_reason TEXT,
      UNIQUE (tenant_id, keycrm_status)
    );

    CREATE TABLE IF NOT EXISTS status_map_order (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL,
      keycrm_status TEXT NOT NULL,
      salesdrive_status TEXT NOT NULL,
      keycrm_status_id INTEGER,
      salesdrive_reason TEXT,
      UNIQUE (tenant_id, keycrm_status)
    );

    CREATE TABLE IF NOT EXISTS reject_reason_lead (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL,
      keycrm_reason TEXT NOT NULL,
      salesdrive_reason TEXT NOT NULL,
      UNIQUE (tenant_id, keycrm_reason)
    );

    CREATE TABLE IF NOT EXISTS reject_reason_order (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL,
      keycrm_reason TEXT NOT NULL,
      salesdrive_status TEXT NOT NULL,
      salesdrive_reason TEXT NOT NULL,
      UNIQUE (tenant_id, keycrm_reason)
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL,
      keycrm_product_id TEXT NOT NULL,
      name TEXT NOT NULL,
      original_sku TEXT,
      internal_sku TEXT NOT NULL,
      salesdrive_synced_at TEXT,
      updated_at TEXT NOT NULL,
      price REAL,
      keycrm_parent_id TEXT,
      category_id INTEGER,
      UNIQUE (tenant_id, keycrm_product_id),
      UNIQUE (tenant_id, internal_sku)
    );

    CREATE TABLE IF NOT EXISTS settings (
      tenant_id INTEGER NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (tenant_id, key)
    );

    CREATE TABLE IF NOT EXISTS sync_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      direction TEXT NOT NULL,
      entity TEXT NOT NULL,
      entity_id TEXT,
      operation TEXT NOT NULL,
      result TEXT NOT NULL,
      detail TEXT
    );

    CREATE TABLE IF NOT EXISTS import_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      trigger TEXT NOT NULL,
      created_count INTEGER DEFAULT 0,
      updated_count INTEGER DEFAULT 0,
      skipped_count INTEGER DEFAULT 0,
      error_count INTEGER DEFAULT 0,
      detail TEXT
    );

    CREATE TABLE IF NOT EXISTS admin_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL,
      actor_login TEXT NOT NULL,
      action TEXT NOT NULL,
      detail TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_admin_actions_created ON admin_actions(created_at DESC);
  `);
}

function seedBootstrapAccount(): void {
  const count = db.prepare('SELECT COUNT(*) AS c FROM accounts').get() as { c: number };
  if (count.c > 0) {
    const first = db.prepare('SELECT id FROM accounts ORDER BY id LIMIT 1').get() as { id: number };
    ensureSettingsForTenant(first.id);
    ensureDefaultOrderMaps(first.id);
    return;
  }

  const now = new Date().toISOString();
  // Login for seed account (CLIENT_CODE stays for SKU prefix, not login).
  const login = 'admin1';
  const info = db
    .prepare(
      `INSERT INTO accounts (
        login, password_hash,
        keycrm_api_key, keycrm_base_url, keycrm_app_base_url,
        salesdrive_base_url, salesdrive_api_key, salesdrive_form_id,
        webhook_secret, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      login,
      hashPassword(cfg.adminPassword),
      cfg.keycrm.apiKey || '',
      cfg.keycrm.baseUrl,
      cfg.keycrm.appBaseUrl,
      cfg.salesdrive.baseUrl || '',
      cfg.salesdrive.apiKey || '',
      cfg.salesdrive.formId || '17',
      cfg.webhookSecret || randomSecret(),
      now,
      now,
    );
  const tenantId = Number(info.lastInsertRowid);
  ensureSettingsForTenant(tenantId);
  seedMapsIfEmpty(tenantId);
  ensureDefaultOrderMaps(tenantId);
}

function ensureSettingsForTenant(tenantId: number): void {
  const tid = assertTenantId(tenantId);
  const defaults: Record<string, string> = {
    client_code: cfg.clientCode,
    confirm_sd_status: 'Підтверджено',
    post_confirm_sd_status: 'Очікує на збірку',
    manager_id: '',
    keycrm_order_source_id: '',
    salesdrive_keycrm_order_field: '',
    salesdrive_keycrm_order_url_field: '',
    publish_products_to_sd: '1',
    skip_pipeline_without_source: '1',
    poll_order_products: '1',
    write_sd_status_notes: '0',
    last_product_import_at: '',
    sku_sequence: '0',
    sku_format: 'CLIENT-{code}-{seq}',
    keycrm_pipeline_name: 'Загальний канбан',
    keycrm_pipeline_id: '',
    salesdrive_user_id: '',
    keycrm_np_delivery_service_id: '1',
  };
  const insert = db.prepare(
    'INSERT OR IGNORE INTO settings (tenant_id, key, value) VALUES (?, ?, ?)',
  );
  for (const [k, v] of Object.entries(defaults)) insert.run(tid, k, v);
}

function ensureDefaultOrderMaps(tenantId: number): void {
  const tid = assertTenantId(tenantId);
  const ensureOrd = db.prepare(
    'INSERT OR IGNORE INTO status_map_order (tenant_id, keycrm_status, salesdrive_status) VALUES (?, ?, ?)',
  );
  ensureOrd.run(tid, 'canceled', 'Скасоване замовлення');
  ensureOrd.run(tid, 'повернення', 'Повернення');
  db.prepare(`DELETE FROM status_map_order WHERE tenant_id = ? AND keycrm_status = 'Отменен'`).run(
    tid,
  );
  const ensureOrdR = db.prepare(
    'INSERT OR IGNORE INTO reject_reason_order (tenant_id, keycrm_reason, salesdrive_status, salesdrive_reason) VALUES (?, ?, ?, ?)',
  );
  ensureOrdR.run(tid, 'did_not_arrange_price', 'Скасоване замовлення', 'Проблеми з грошима');
  ensureOrdR.run(tid, 'canceled', 'Скасоване замовлення', 'Відміна через менеджера');
}

function seedMapsIfEmpty(tenantId: number): void {
  const tid = assertTenantId(tenantId);
  const n = db
    .prepare('SELECT COUNT(*) AS c FROM status_map_pipeline WHERE tenant_id = ?')
    .get(tid) as { c: number };
  if (n.c > 0) return;

  const pipe = db.prepare(
    'INSERT INTO status_map_pipeline (tenant_id, keycrm_status, salesdrive_status, creates_order) VALUES (?, ?, ?, ?)',
  );
  pipe.run(tid, 'Нові задачі', 'Новий', 0);
  pipe.run(tid, 'Думає', 'В роботі 📞 (Особисті передзвони)', 0);
  pipe.run(tid, 'Недозв (Спроба 1)', 'Не додзвонилися (таймер)', 0);
  pipe.run(tid, 'Оформлення замовлення', 'Підтверджено', 0);
  pipe.run(tid, 'Очікуємо оплату', 'Очікує рахунок-фактуру', 0);
  pipe.run(tid, 'Виконано', 'Успішний продаж', 0);

  const ord = db.prepare(
    'INSERT INTO status_map_order (tenant_id, keycrm_status, salesdrive_status) VALUES (?, ?, ?)',
  );
  ord.run(tid, 'Новый', 'Очікує на збірку');
  ord.run(tid, 'Очікування оплати', 'Очікування оплати');
  ord.run(tid, 'Сплачено', 'Повідомили про оплату');
  ord.run(tid, 'Ремонт', 'Виробництво(ремонт)');
  ord.run(tid, 'Переробка', 'Виробництво(Переробка)');
  ord.run(tid, 'Передан в Доставку', 'Укомплектовано');
  ord.run(tid, 'В дорозі (Нова Пошта)', 'Відправлено');
  ord.run(tid, 'На відділенні', 'Прибув на відділення');
  ord.run(tid, 'Выполнен', 'Успішний продаж');
  ord.run(tid, 'canceled', 'Скасоване замовлення');
  ord.run(tid, 'повернення', 'Повернення');

  const leadR = db.prepare(
    'INSERT INTO reject_reason_lead (tenant_id, keycrm_reason, salesdrive_reason) VALUES (?, ?, ?)',
  );
  leadR.run(tid, 'Не цільовий', 'Помилкове замовлення');
  leadR.run(tid, 'Недозвон', "Не вдалось зв'язатись");
  leadR.run(tid, 'Нет в наличии', 'Закінчився товар');
  leadR.run(tid, 'Купил в другом месте', 'Вже придбав в іншому магазині');
  leadR.run(tid, 'Некорректные данные', 'Неправильний номер');
  leadR.run(tid, 'Дорого', 'Проблеми з грошима');

  const ordR = db.prepare(
    'INSERT INTO reject_reason_order (tenant_id, keycrm_reason, salesdrive_status, salesdrive_reason) VALUES (?, ?, ?, ?)',
  );
  ordR.run(tid, 'НЕДОЗВОН', 'Скасоване замовлення', "Не вдалось зв'язатись");
  ordR.run(tid, 'КУПИЛ В ДРУГОМ МЕСТЕ', 'Скасоване замовлення', 'Вже придбав в іншому магазині');
  ordR.run(tid, 'НЕТ В НАЛИЧИИ', 'Скасоване замовлення', 'Закінчився товар');
  ordR.run(tid, 'ВІДМОВА ВІД ОТРИМАННЯ', 'Відмова', 'ВІДМОВА: Передумав');
  ordR.run(tid, 'did_not_arrange_price', 'Скасоване замовлення', 'Проблеми з грошима');
  ordR.run(tid, 'canceled', 'Скасоване замовлення', 'Відміна через менеджера');

  logEvent({
    tenantId: tid,
    direction: 'system',
    entity: 'seed',
    entityId: null,
    operation: 'init',
    result: 'ok',
    detail: `seeded tenant ${tid}`,
  });
}

/** Used when creating a brand-new account from admin. */
export function seedTenantDefaults(tenantId: number): void {
  ensureSettingsForTenant(tenantId);
  seedMapsIfEmpty(tenantId);
  ensureDefaultOrderMaps(tenantId);
}

export function logEvent(input: {
  tenantId: number;
  direction: string;
  entity: string;
  entityId: string | null;
  operation: string;
  result: string;
  detail?: string | null;
}): void {
  const tenantId = assertTenantId(input.tenantId);
  getDb()
    .prepare(
      `INSERT INTO sync_events (tenant_id, created_at, direction, entity, entity_id, operation, result, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      tenantId,
      new Date().toISOString(),
      input.direction,
      input.entity,
      input.entityId,
      input.operation,
      input.result,
      input.detail ?? null,
    );
}

export type AdminActionRow = {
  id: number;
  tenant_id: number;
  actor_login: string;
  action: string;
  detail: string | null;
  created_at: string;
};

/** Cabinet audit trail (no secrets — callers must pass safe detail). */
export function logAdminAction(input: {
  tenantId: number;
  actorLogin: string;
  action: string;
  detail?: string | null;
}): void {
  const tenantId = assertTenantId(input.tenantId);
  getDb()
    .prepare(
      `INSERT INTO admin_actions (tenant_id, actor_login, action, detail, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      tenantId,
      input.actorLogin,
      input.action,
      input.detail ?? null,
      new Date().toISOString(),
    );
}

export function listAdminActions(limit = 200): AdminActionRow[] {
  return getDb()
    .prepare(
      `SELECT id, tenant_id, actor_login, action, detail, created_at
       FROM admin_actions ORDER BY id DESC LIMIT ?`,
    )
    .all(limit) as AdminActionRow[];
}

export function getSetting(tenantId: number, key: string, fallback = ''): string {
  const tid = assertTenantId(tenantId);
  const row = getDb()
    .prepare('SELECT value FROM settings WHERE tenant_id = ? AND key = ?')
    .get(tid, key) as { value: string } | undefined;
  return row?.value ?? fallback;
}

export function setSetting(tenantId: number, key: string, value: string): void {
  const tid = assertTenantId(tenantId);
  getDb()
    .prepare(
      `INSERT INTO settings (tenant_id, key, value) VALUES (?, ?, ?)
       ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value`,
    )
    .run(tid, key, value);
}

export function findLinkByCard(tenantId: number, cardId: string): LinkRow | undefined {
  const tid = assertTenantId(tenantId);
  return getDb()
    .prepare('SELECT * FROM links WHERE tenant_id = ? AND keycrm_pipeline_card_id = ?')
    .get(tid, cardId) as LinkRow | undefined;
}

export function findLinkByOrder(tenantId: number, orderId: string): LinkRow | undefined {
  const tid = assertTenantId(tenantId);
  return getDb()
    .prepare('SELECT * FROM links WHERE tenant_id = ? AND keycrm_order_id = ?')
    .get(tid, orderId) as LinkRow | undefined;
}

export function findLinkBySd(tenantId: number, sdId: string): LinkRow | undefined {
  const tid = assertTenantId(tenantId);
  return getDb()
    .prepare('SELECT * FROM links WHERE tenant_id = ? AND salesdrive_request_id = ?')
    .get(tid, sdId) as LinkRow | undefined;
}

export function listLinksWithOrder(tenantId: number): LinkRow[] {
  const tid = assertTenantId(tenantId);
  return getDb()
    .prepare(
      `SELECT * FROM links
       WHERE tenant_id = ? AND keycrm_order_id IS NOT NULL AND TRIM(keycrm_order_id) != ''`,
    )
    .all(tid) as LinkRow[];
}

export function setLinkProductsFp(
  tenantId: number,
  salesdriveRequestId: string,
  fp: string,
): void {
  const tid = assertTenantId(tenantId);
  getDb()
    .prepare(
      `UPDATE links SET products_fp = ?, updated_at = ? WHERE tenant_id = ? AND salesdrive_request_id = ?`,
    )
    .run(fp, new Date().toISOString(), tid, salesdriveRequestId);
}

export function upsertLink(input: {
  tenantId: number;
  salesdriveRequestId: string;
  keycrmPipelineCardId?: string | null;
  keycrmOrderId?: string | null;
}): LinkRow {
  const tenantId = assertTenantId(input.tenantId);
  const now = new Date().toISOString();
  const existing =
    findLinkBySd(tenantId, input.salesdriveRequestId) ||
    (input.keycrmPipelineCardId
      ? findLinkByCard(tenantId, input.keycrmPipelineCardId)
      : undefined) ||
    (input.keycrmOrderId ? findLinkByOrder(tenantId, input.keycrmOrderId) : undefined);

  if (existing) {
    getDb()
      .prepare(
        `UPDATE links SET
          salesdrive_request_id = ?,
          keycrm_pipeline_card_id = COALESCE(?, keycrm_pipeline_card_id),
          keycrm_order_id = COALESCE(?, keycrm_order_id),
          updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
      )
      .run(
        input.salesdriveRequestId,
        input.keycrmPipelineCardId ?? null,
        input.keycrmOrderId ?? null,
        now,
        existing.id,
        tenantId,
      );
    return findLinkBySd(tenantId, input.salesdriveRequestId)!;
  }

  getDb()
    .prepare(
      `INSERT INTO links (tenant_id, salesdrive_request_id, keycrm_pipeline_card_id, keycrm_order_id, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      tenantId,
      input.salesdriveRequestId,
      input.keycrmPipelineCardId ?? null,
      input.keycrmOrderId ?? null,
      now,
    );
  return findLinkBySd(tenantId, input.salesdriveRequestId)!;
}

export function wasRecentlySynced(
  tenantId: number,
  direction: string,
  entity: string,
  entityId: string,
  operation: string,
  windowMs = 60_000,
): boolean {
  const tid = assertTenantId(tenantId);
  const row = getDb()
    .prepare(
      `SELECT created_at FROM sync_events
       WHERE tenant_id = ? AND direction = ? AND entity = ? AND entity_id = ? AND operation = ? AND result = 'ok'
       ORDER BY id DESC LIMIT 1`,
    )
    .get(tid, direction, entity, entityId, operation) as { created_at: string } | undefined;
  if (!row) return false;
  return Date.now() - Date.parse(row.created_at) < windowMs;
}

/**
 * Opposite-direction echo guard (any operation).
 * Production logs `keycrm→salesdrive` / `salesdrive→keycrm`; the old
 * `bridge→*` directions were never written, so echo skip never fired and
 * SD↔KC webhooks ping-ponged statuses.
 */
export function wasRecentlyTouched(
  tenantId: number,
  direction: string,
  entity: string,
  entityId: string,
  windowMs = 45_000,
): boolean {
  const tid = assertTenantId(tenantId);
  if (!entityId) return false;
  const row = getDb()
    .prepare(
      `SELECT created_at FROM sync_events
       WHERE tenant_id = ? AND direction = ? AND entity = ? AND entity_id = ? AND result = 'ok'
       ORDER BY id DESC LIMIT 1`,
    )
    .get(tid, direction, entity, String(entityId)) as { created_at: string } | undefined;
  if (!row) return false;
  return Date.now() - Date.parse(row.created_at) < windowMs;
}
