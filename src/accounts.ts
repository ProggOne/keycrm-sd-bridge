import type { AccountCreds } from './account-context.js';
import { cfg } from './config.js';
import { getDb } from './db.js';
import { assertTenantId, hashPassword, randomSecret, verifyPassword } from './password.js';

export type AccountType = 'keycrm' | 'nexus';

export type AccountRow = {
  id: number;
  login: string;
  password_hash: string;
  account_type: AccountType;
  keycrm_api_key: string;
  keycrm_base_url: string;
  keycrm_app_base_url: string;
  salesdrive_base_url: string;
  salesdrive_api_key: string;
  salesdrive_form_id: string;
  nexus_base_url: string;
  nexus_api_token: string;
  webhook_secret: string;
  created_at: string;
  updated_at: string;
};

export { assertTenantId } from './password.js';

function normalizeAccountType(raw: string | null | undefined, login?: string): AccountType {
  if (raw === 'nexus') return 'nexus';
  if (login?.trim().toLowerCase() === 'nexus') return 'nexus';
  return 'keycrm';
}

export function isNexusAccount(row: AccountRow): boolean {
  return normalizeAccountType(row.account_type, row.login) === 'nexus';
}

export function isKeycrmAccount(row: AccountRow): boolean {
  return !isNexusAccount(row);
}

export function accountToCreds(row: AccountRow): AccountCreds {
  const accountType = normalizeAccountType(row.account_type, row.login);
  return {
    id: row.id,
    login: row.login,
    accountType,
    keycrm: {
      apiKey: row.keycrm_api_key,
      baseUrl: row.keycrm_base_url.replace(/\/$/, ''),
      appBaseUrl: row.keycrm_app_base_url.replace(/\/$/, ''),
    },
    salesdrive: {
      baseUrl: row.salesdrive_base_url.replace(/\/$/, ''),
      apiKey: row.salesdrive_api_key,
      formId: row.salesdrive_form_id,
    },
    nexus:
      accountType === 'nexus'
        ? {
            baseUrl: (row.nexus_base_url || 'https://nexus-zone.site/api/integration').replace(
              /\/$/,
              '',
            ),
            apiToken: row.nexus_api_token || '',
          }
        : undefined,
    webhookSecret: row.webhook_secret,
  };
}

export function accountHasApiKeys(row: AccountRow): boolean {
  if (isNexusAccount(row)) {
    return Boolean(
      row.nexus_api_token?.trim() &&
        row.salesdrive_api_key?.trim() &&
        row.salesdrive_base_url?.trim(),
    );
  }
  return Boolean(
    row.keycrm_api_key?.trim() &&
      row.salesdrive_api_key?.trim() &&
      row.salesdrive_base_url?.trim(),
  );
}

export function listAccounts(): AccountRow[] {
  return getDb().prepare('SELECT * FROM accounts ORDER BY id').all() as AccountRow[];
}

export function listNexusAccounts(): AccountRow[] {
  return listAccounts().filter(isNexusAccount);
}

export function listKeycrmAccounts(): AccountRow[] {
  return listAccounts().filter(isKeycrmAccount);
}

export function getAccountById(id: number): AccountRow | undefined {
  return getDb()
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .get(assertTenantId(id)) as AccountRow | undefined;
}

/** Prefer Autostar tenant #1 so KeyCRM settings open first after login. */
export function defaultCompanyId(): number | null {
  const prefer = getAccountById(1);
  if (prefer) return prefer.id;
  const first = listAccounts()[0];
  return first?.id ?? null;
}

export function getAccountByLogin(login: string): AccountRow | undefined {
  return getDb()
    .prepare('SELECT * FROM accounts WHERE login = ?')
    .get(login.trim()) as AccountRow | undefined;
}

export function authenticateAccount(login: string, password: string): AccountRow | null {
  const row = getAccountByLogin(login);
  if (!row) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  return row;
}

export function createAccount(input: {
  login: string;
  password: string;
  accountType?: AccountType;
  keycrmApiKey?: string;
  keycrmBaseUrl?: string;
  keycrmAppBaseUrl?: string;
  salesdriveBaseUrl?: string;
  salesdriveApiKey?: string;
  salesdriveFormId?: string;
  nexusBaseUrl?: string;
  nexusApiToken?: string;
  webhookSecret?: string;
}): AccountRow {
  const login = input.login.trim();
  if (!login) throw new Error('login required');
  if (!input.password) throw new Error('password required');
  const accountType = normalizeAccountType(input.accountType, login);
  const now = new Date().toISOString();
  const webhookSecret = input.webhookSecret?.trim() || randomSecret();
  const defaultFormId = accountType === 'nexus' ? '15' : cfg.salesdrive.formId || '17';
  const info = getDb()
    .prepare(
      `INSERT INTO accounts (
        login, password_hash, account_type,
        keycrm_api_key, keycrm_base_url, keycrm_app_base_url,
        salesdrive_base_url, salesdrive_api_key, salesdrive_form_id,
        nexus_base_url, nexus_api_token,
        webhook_secret, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      login,
      hashPassword(input.password),
      accountType,
      input.keycrmApiKey?.trim() || '',
      (input.keycrmBaseUrl || cfg.keycrm.baseUrl).replace(/\/$/, ''),
      (input.keycrmAppBaseUrl || cfg.keycrm.appBaseUrl).replace(/\/$/, ''),
      (input.salesdriveBaseUrl || '').replace(/\/$/, ''),
      input.salesdriveApiKey?.trim() || '',
      input.salesdriveFormId?.trim() || defaultFormId,
      (input.nexusBaseUrl || (accountType === 'nexus' ? 'https://nexus-zone.site/api/integration' : '')).replace(
        /\/$/,
        '',
      ),
      input.nexusApiToken?.trim() || '',
      webhookSecret,
      now,
      now,
    );
  return getAccountById(Number(info.lastInsertRowid))!;
}

export function updateAccountCredentials(
  id: number,
  patch: {
    accountType?: AccountType;
    keycrmApiKey?: string;
    keycrmBaseUrl?: string;
    keycrmAppBaseUrl?: string;
    salesdriveBaseUrl?: string;
    salesdriveApiKey?: string;
    salesdriveFormId?: string;
    nexusBaseUrl?: string;
    nexusApiToken?: string;
    webhookSecret?: string;
    password?: string;
  },
): AccountRow {
  const row = getAccountById(id);
  if (!row) throw new Error(`account ${id} not found`);
  const now = new Date().toISOString();
  const accountType = normalizeAccountType(
    patch.accountType ?? row.account_type,
    row.login,
  );
  getDb()
    .prepare(
      `UPDATE accounts SET
        password_hash = ?,
        account_type = ?,
        keycrm_api_key = ?,
        keycrm_base_url = ?,
        keycrm_app_base_url = ?,
        salesdrive_base_url = ?,
        salesdrive_api_key = ?,
        salesdrive_form_id = ?,
        nexus_base_url = ?,
        nexus_api_token = ?,
        webhook_secret = ?,
        updated_at = ?
       WHERE id = ?`,
    )
    .run(
      patch.password ? hashPassword(patch.password) : row.password_hash,
      accountType,
      patch.keycrmApiKey ?? row.keycrm_api_key,
      (patch.keycrmBaseUrl ?? row.keycrm_base_url).replace(/\/$/, ''),
      (patch.keycrmAppBaseUrl ?? row.keycrm_app_base_url).replace(/\/$/, ''),
      (patch.salesdriveBaseUrl ?? row.salesdrive_base_url).replace(/\/$/, ''),
      patch.salesdriveApiKey ?? row.salesdrive_api_key,
      patch.salesdriveFormId ?? row.salesdrive_form_id,
      (patch.nexusBaseUrl ?? row.nexus_base_url ?? '').replace(/\/$/, ''),
      patch.nexusApiToken ?? row.nexus_api_token ?? '',
      patch.webhookSecret ?? row.webhook_secret,
      now,
      id,
    );
  return getAccountById(id)!;
}

/** Seed settings defaults for a newly created tenant (maps seeded separately if empty). */
export function ensureTenantSettings(tenantId: number): void {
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
    nexus_orders_since: '',
    nexus_last_product_sync_at: '',
  };
  const insert = getDb().prepare(
    'INSERT OR IGNORE INTO settings (tenant_id, key, value) VALUES (?, ?, ?)',
  );
  for (const [k, v] of Object.entries(defaults)) insert.run(tid, k, v);
}
