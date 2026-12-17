import Fastify, { type FastifyBaseLogger, type FastifyReply } from 'fastify';
import formbody from '@fastify/formbody';
import cron from 'node-cron';
import { runWithAccountAsync } from './account-context.js';
import {
  authenticateAdminUser,
  getAdminUserById,
  seedAdminUsers,
} from './admin-users.js';
import {
  accountHasApiKeys,
  accountToCreds,
  createAccount,
  defaultCompanyId,
  getAccountById,
  isNexusAccount,
  listAccounts,
  listKeycrmAccounts,
  listNexusAccounts,
  updateAccountCredentials,
  type AccountType,
} from './accounts.js';
import {
  addOrderMap,
  addPipelineMap,
  addRejectLeadMap,
  addRejectOrderMap,
  adminAccountsPage,
  adminEvents,
  adminHome,
  adminLoginPage,
  adminMaps,
  adminProducts,
  adminSetupPage,
  deleteOrderMap,
  deletePipelineMap,
  deleteRejectLeadMap,
  deleteRejectOrderMap,
  refreshPipelineSourcesFromKeycrm,
  runProductImportAction,
  runStatusRefresh,
  savePipelineSourceAllowlist,
  saveSetting,
  validateStatusMapReason,
} from './admin/pages.js';
import {
  SESSION_COOKIE,
  clearMapsFlashCookieHeader,
  clearProductsFlashCookieHeader,
  clearSessionCookieHeader,
  createSessionCookie,
  csrfToken,
  mapsFlashCookieHeader,
  parseCookieHeader,
  productsFlashCookieHeader,
  readMapsFlash,
  readProductsFlash,
  sessionCookieHeader,
  verifyCsrf,
  verifySessionCookie,
  type SessionPayload,
} from './admin/session.js';
import { cfg } from './config.js';
import { initDb, logAdminAction, seedTenantDefaults } from './db.js';
import { randomSecret } from './password.js';
import { runProductImport } from './services/products.js';
import {
  handleNexusHook,
  pollNexusOrdersSince,
  syncNexusProductsNightly,
  syncNexusTtnWriteback,
} from './services/nexus-sync.js';
import {
  handleKeycrmHook,
  handleSalesdriveHook,
  syncLinkedOrderProducts,
} from './services/sync.js';

initDb();
seedAdminUsers();

const app = Fastify({ logger: true });
await app.register(formbody);

type AdminReq = {
  headers: Record<string, unknown>;
  adminSession?: string;
  accountId?: number;
  accountLogin?: string;
  userId?: number;
  userLogin?: string;
};

function sessionFromReq(req: { headers: Record<string, unknown> }): string | null {
  const cookies = parseCookieHeader(String(req.headers.cookie || ''));
  const raw = cookies[SESSION_COOKIE];
  if (!verifySessionCookie(raw)) return null;
  return raw;
}

function sessionPayload(req: AdminReq): SessionPayload | null {
  const raw = req.adminSession || sessionFromReq(req);
  return verifySessionCookie(raw || undefined);
}

function requireCsrf(req: { body?: unknown }, sessionCookie: string): boolean {
  const body = (req.body || {}) as { _csrf?: string };
  return verifyCsrf(sessionCookie, body._csrf);
}

function accountIdOf(req: AdminReq): number {
  const id = req.accountId ?? sessionPayload(req)?.companyId ?? sessionPayload(req)?.accountId;
  if (!id) throw new Error('no company in session');
  return id;
}

function userLoginOf(req: AdminReq): string {
  return String(req.userLogin || req.accountLogin || '');
}

async function withAccount<T>(accountId: number, fn: () => Promise<T>): Promise<T> {
  const row = getAccountById(accountId);
  if (!row) throw new Error(`account ${accountId} not found`);
  return runWithAccountAsync(accountToCreds(row), fn);
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="7" fill="#0B2249"/>
  <rect x="1" y="1" width="30" height="30" rx="6" fill="none" stroke="#114F99" stroke-width="1.5"/>
  <path d="M7 12h14m0 0-4-4m4 4-4 4" fill="none" stroke="#ECCA3E" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M25 20H11m0 0 4-4m-4 4 4 4" fill="none" stroke="#D5D3C9" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

app.get('/favicon.svg', async (_req, reply) => {
  return reply
    .header('Cache-Control', 'public, max-age=86400')
    .type('image/svg+xml')
    .send(FAVICON_SVG);
});

app.get('/favicon.ico', async (_req, reply) => reply.redirect('/favicon.svg'));

app.get('/health', async () => ({ ok: true, dryRun: cfg.dryRun }));

async function handleKeycrmHttp(
  accountId: number,
  body: unknown,
  reply: FastifyReply,
  log: FastifyBaseLogger,
) {
  const account = getAccountById(accountId);
  if (!account) return reply.code(404).send({ ok: false, detail: 'unknown account' });
  if (body == null || typeof body !== 'object') {
    return reply.code(400).send({ ok: false, detail: 'JSON body required' });
  }
  try {
    const result = await runWithAccountAsync(accountToCreds(account), () =>
      handleKeycrmHook(accountId, body as never),
    );
    return reply.send(result);
  } catch (e) {
    log.error(e);
    return reply.code(500).send({ ok: false, detail: String(e) });
  }
}

/**
 * Resolve webhook tenant id from path segment.
 * - missing / empty / trailing-slash → legacy tenant 1 (Autostar)
 * - non-numeric junk → null (404)
 */
function parseHookAccountId(raw: string | undefined): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return 1;
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Legacy KeyCRM automation URL (no account id) → bootstrap tenant 1 (Autostar). */
app.post('/hooks/keycrm', async (req, reply) => handleKeycrmHttp(1, req.body, reply, req.log));

app.post<{ Params: { accountId: string } }>('/hooks/keycrm/:accountId', async (req, reply) => {
  const accountId = parseHookAccountId(req.params.accountId);
  if (accountId == null) return reply.code(404).send({ ok: false, detail: 'unknown account' });
  return handleKeycrmHttp(accountId, req.body, reply, req.log);
});

async function handleSalesdriveHttp(
  accountId: number,
  body: unknown,
  query: { secret?: string },
  reply: FastifyReply,
  log: FastifyBaseLogger,
) {
  const account = getAccountById(accountId);
  if (!account) return reply.code(404).send({ ok: false, detail: 'unknown account' });
  if (!query.secret || query.secret !== account.webhook_secret) {
    return reply.code(401).send({ ok: false, detail: 'bad secret' });
  }
  try {
    const result = await runWithAccountAsync(accountToCreds(account), () =>
      handleSalesdriveHook(accountId, body as never),
    );
    return reply.code(result.ok ? 200 : 422).send(result);
  } catch (e) {
    log.error(e);
    return reply.code(500).send({ ok: false, detail: String(e) });
  }
}

/** Legacy SalesDrive webhook URL (no account id) → bootstrap tenant 1 (Autostar). */
app.post('/hooks/salesdrive', async (req, reply) =>
  handleSalesdriveHttp(1, req.body, req.query as { secret?: string }, reply, req.log),
);

app.post<{ Params: { accountId: string } }>('/hooks/salesdrive/:accountId', async (req, reply) => {
  const accountId = parseHookAccountId(req.params.accountId);
  if (accountId == null) return reply.code(404).send({ ok: false, detail: 'unknown account' });
  return handleSalesdriveHttp(
    accountId,
    req.body,
    req.query as { secret?: string },
    reply,
    req.log,
  );
});

async function handleNexusHttp(
  accountId: number,
  body: unknown,
  query: { secret?: string },
  reply: FastifyReply,
  log: FastifyBaseLogger,
  deliveryId?: string,
) {
  const account = getAccountById(accountId);
  if (!account) return reply.code(404).send({ ok: false, detail: 'unknown account' });
  if (!isNexusAccount(account)) {
    return reply.code(404).send({ ok: false, detail: 'not a nexus account' });
  }
  // Optional secret (same as SD hook) — if Nexus cannot send it, leave empty on account.
  if (account.webhook_secret && query.secret && query.secret !== account.webhook_secret) {
    return reply.code(401).send({ ok: false, detail: 'bad secret' });
  }
  if (body == null || typeof body !== 'object') {
    return reply.code(400).send({ ok: false, detail: 'JSON body required' });
  }
  try {
    const result = await runWithAccountAsync(accountToCreds(account), () =>
      handleNexusHook(accountId, body as never, deliveryId),
    );
    // 200 on success and on duplicates — Nexus retries up to 8× unless they get 200.
    return reply.code(result.ok ? 200 : 422).send(result);
  } catch (e) {
    log.error(e);
    return reply.code(500).send({ ok: false, detail: String(e) });
  }
}

/** Nexus order.created → SalesDrive form 15. Isolated from KeyCRM hooks. */
app.post<{ Params: { accountId: string } }>('/hooks/nexus/:accountId', async (req, reply) => {
  const accountId = parseHookAccountId(req.params.accountId);
  if (accountId == null) return reply.code(404).send({ ok: false, detail: 'unknown account' });
  const deliveryId = String(req.headers['x-nexus-delivery'] || '').trim();
  return handleNexusHttp(
    accountId,
    req.body,
    req.query as { secret?: string },
    reply,
    req.log,
    deliveryId || undefined,
  );
});

app.get('/admin/login', async (_req, reply) => {
  return reply.type('text/html').send(adminLoginPage());
});

app.post('/admin/login', async (req, reply) => {
  const body = req.body as { login?: string; password?: string };
  const user = authenticateAdminUser(String(body.login || ''), String(body.password || ''));
  if (!user) {
    return reply.code(401).type('text/html').send(adminLoginPage('Невірний логін або пароль'));
  }
  const companyId = defaultCompanyId();
  if (companyId == null) {
    return reply
      .code(500)
      .type('text/html')
      .send(adminLoginPage('Немає жодної компанії в БД'));
  }
  const company = getAccountById(companyId)!;
  logAdminAction({
    tenantId: company.id,
    actorLogin: user.login,
    action: 'login',
    detail: `company=${company.login}`,
  });
  const value = createSessionCookie(user.id, company.id);
  void reply.header('Set-Cookie', sessionCookieHeader(value));
  if (!accountHasApiKeys(company)) {
    return reply.redirect('/admin/setup');
  }
  return reply.redirect(isNexusAccount(company) ? '/admin/events' : '/admin/maps');
});

app.addHook('onRequest', async (req, reply) => {
  const path = req.url.split('?')[0] || '';
  if (!path.startsWith('/admin')) return;
  if (path === '/admin/login') return;

  const session = sessionFromReq(req);
  if (!session) {
    if (req.method === 'GET' || req.method === 'HEAD') {
      return reply.redirect('/admin/login');
    }
    return reply.code(403).type('text/plain').send('Forbidden');
  }

  const payload = verifySessionCookie(session);
  if (!payload) {
    void reply.header('Set-Cookie', clearSessionCookieHeader());
    return reply.redirect('/admin/login');
  }
  const user = getAdminUserById(payload.userId);
  const account = getAccountById(payload.companyId);
  if (!user || !account) {
    void reply.header('Set-Cookie', clearSessionCookieHeader());
    return reply.redirect('/admin/login');
  }

  (req as AdminReq).adminSession = session;
  (req as AdminReq).accountId = account.id;
  (req as AdminReq).accountLogin = account.login;
  (req as AdminReq).userId = user.id;
  (req as AdminReq).userLogin = user.login;

  // Force setup until API keys exist (except setup/logout/company switch).
  if (
    !accountHasApiKeys(account) &&
    path !== '/admin/setup' &&
    path !== '/admin/logout' &&
    path !== '/admin/company/switch' &&
    path !== '/admin/accounts' &&
    !path.startsWith('/admin/setup')
  ) {
    if (req.method === 'GET' || req.method === 'HEAD') {
      return reply.redirect('/admin/setup');
    }
  }
});

app.addHook('preHandler', async (req, reply) => {
  const path = req.url.split('?')[0] || '';
  if (!path.startsWith('/admin') || path === '/admin/login') return;
  if (req.method !== 'POST') return;
  const session = (req as AdminReq).adminSession || sessionFromReq(req);
  if (!session || !requireCsrf(req, session)) {
    return reply.code(403).type('text/plain').send('Bad CSRF');
  }
});

function csrfOf(req: AdminReq): string {
  const session = req.adminSession || sessionFromReq(req);
  return session ? csrfToken(session) : '';
}

function layoutLogin(req: AdminReq): string | undefined {
  // Badge shows human user; company is in the switcher.
  return req.userLogin || req.accountLogin;
}

app.post('/admin/company/switch', async (req, reply) => {
  const userId = (req as AdminReq).userId;
  const actor = userLoginOf(req as AdminReq);
  if (!userId) return reply.redirect('/admin/login');
  const body = req.body as { company_id?: string };
  const companyId = Number(body.company_id);
  const company = getAccountById(companyId);
  if (!company) {
    return reply.redirect('/admin/accounts?error=' + encodeURIComponent('Невідома компанія'));
  }
  const value = createSessionCookie(userId, company.id);
  void reply.header('Set-Cookie', sessionCookieHeader(value));
  logAdminAction({
    tenantId: company.id,
    actorLogin: actor,
    action: 'company.switch',
    detail: `company=${company.login} id=${company.id}`,
  });
  if (!accountHasApiKeys(company)) return reply.redirect('/admin/setup');
  return reply.redirect(isNexusAccount(company) ? '/admin/events' : '/admin/maps');
});

app.get('/admin', async (req, reply) => {
  const q = req.query as { notice?: string };
  const tenantId = accountIdOf(req as AdminReq);
  const html = await withAccount(tenantId, () =>
    adminHome(csrfOf(req as AdminReq), tenantId, { notice: q.notice }),
  );
  return reply.type('text/html').send(html);
});

app.get('/admin/maps', async (req, reply) => {
  const flash = readMapsFlash(String(req.headers.cookie || ''));
  void reply.header('Set-Cookie', clearMapsFlashCookieHeader());
  const tenantId = accountIdOf(req as AdminReq);
  return reply
    .type('text/html')
    .send(adminMaps(csrfOf(req as AdminReq), tenantId, flash));
});

app.get('/admin/products', async (req, reply) => {
  const q = req.query as Record<string, string | undefined>;
  const tenantId = accountIdOf(req as AdminReq);
  const flash = readProductsFlash(req.headers.cookie);
  void reply.header('Set-Cookie', clearProductsFlashCookieHeader());
  return reply
    .type('text/html')
    .send(adminProducts(csrfOf(req as AdminReq), tenantId, q, flash));
});

app.get('/admin/events', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  return reply.type('text/html').send(adminEvents(csrfOf(req as AdminReq), tenantId));
});

app.get('/admin/setup', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const q = req.query as { notice?: string; error?: string };
  return reply.type('text/html').send(
    adminSetupPage(csrfOf(req as AdminReq), tenantId, {
      notice: q.notice,
      error: q.error,
      accountLogin: layoutLogin(req as AdminReq),
    }),
  );
});

app.post('/admin/setup', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const body = req.body as Record<string, string | undefined>;
  const current = getAccountById(tenantId);
  if (!current) return reply.redirect('/admin/login');
  const accountType = (body.account_type === 'nexus' ? 'nexus' : current.account_type || 'keycrm') as AccountType;
  updateAccountCredentials(tenantId, {
    accountType,
    keycrmApiKey: body.keycrm_api_key?.trim() || current.keycrm_api_key,
    keycrmBaseUrl: body.keycrm_base_url?.trim() || current.keycrm_base_url,
    keycrmAppBaseUrl: body.keycrm_app_base_url?.trim() || current.keycrm_app_base_url,
    salesdriveBaseUrl: body.salesdrive_base_url?.trim() || current.salesdrive_base_url,
    salesdriveApiKey: body.salesdrive_api_key?.trim() || current.salesdrive_api_key,
    salesdriveFormId: body.salesdrive_form_id?.trim() || current.salesdrive_form_id,
    nexusBaseUrl: body.nexus_base_url?.trim() || current.nexus_base_url,
    nexusApiToken: body.nexus_api_token?.trim() || current.nexus_api_token,
    webhookSecret: body.webhook_secret?.trim() || current.webhook_secret,
  });
  logAdminAction({
    tenantId,
    actorLogin: userLoginOf(req as AdminReq) || current.login,
    action: 'setup.save',
    detail: `оновлено credentials/URLs type=${accountType}`,
  });
  return reply.redirect('/admin/setup?notice=' + encodeURIComponent('Збережено'));
});

app.get('/admin/accounts', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const q = req.query as { notice?: string; error?: string };
  return reply.type('text/html').send(
    adminAccountsPage(csrfOf(req as AdminReq), tenantId, {
      notice: q.notice,
      error: q.error,
      accountLogin: layoutLogin(req as AdminReq),
    }),
  );
});

app.post('/admin/accounts', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const actor = userLoginOf(req as AdminReq);
  const body = req.body as { login?: string; account_type?: string };
  try {
    const accountType: AccountType =
      body.account_type === 'nexus' || String(body.login || '').trim().toLowerCase() === 'nexus'
        ? 'nexus'
        : 'keycrm';
    // Company rows are not logins — random unused password hash.
    const created = createAccount({
      login: String(body.login || ''),
      password: randomSecret(),
      accountType,
    });
    seedTenantDefaults(created.id);
    logAdminAction({
      tenantId,
      actorLogin: actor,
      action: 'account.create',
      detail: `company=${created.login} id=${created.id} type=${accountType}`,
    });
    return reply.redirect(
      '/admin/accounts?notice=' + encodeURIComponent(`Створено компанію #${created.id}`),
    );
  } catch (e) {
    return reply.type('text/html').send(
      adminAccountsPage(csrfOf(req as AdminReq), tenantId, {
        error: e instanceof Error ? e.message : String(e),
        accountLogin: layoutLogin(req as AdminReq),
      }),
    );
  }
});

app.post('/admin/logout', async (req, reply) => {
  const tenantId = (req as AdminReq).accountId;
  const actor = userLoginOf(req as AdminReq);
  if (tenantId != null && actor) {
    logAdminAction({ tenantId, actorLogin: actor, action: 'logout' });
  }
  void reply.header('Set-Cookie', clearSessionCookieHeader());
  return reply.redirect('/admin/login');
});

app.post('/admin/settings', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const body = req.body as { key?: string; value?: string };
  if (body.key) {
    saveSetting(tenantId, body.key, body.value ?? '');
    logAdminAction({
      tenantId,
      actorLogin: String((req as AdminReq).accountLogin || ''),
      action: 'settings.save',
      detail: `key=${body.key}`,
    });
  }
  return reply.redirect('/admin');
});

app.post('/admin/sources', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const body = req.body as { allowed?: string | string[] };
  const raw = body.allowed;
  const ids = Array.isArray(raw) ? raw : raw != null && raw !== '' ? [raw] : [];
  savePipelineSourceAllowlist(tenantId, ids.map(String));
  logAdminAction({
    tenantId,
    actorLogin: String((req as AdminReq).accountLogin || ''),
    action: 'sources.save',
    detail: `allowed=${ids.length}`,
  });
  return reply.redirect('/admin?notice=' + encodeURIComponent('Джерела збережено'));
});

app.post('/admin/sources/refresh', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const r = await withAccount(tenantId, () => refreshPipelineSourcesFromKeycrm(tenantId));
  logAdminAction({
    tenantId,
    actorLogin: String((req as AdminReq).accountLogin || ''),
    action: 'sources.refresh',
    detail: r.ok ? `count=${r.count}` : `error=${r.detail || 'unknown'}`,
  });
  const notice = r.ok
    ? `Оновлено джерел: ${r.count}${r.seeded ? ' (усі увімкнено вперше)' : ''}`
    : `Помилка оновлення: ${r.detail || 'unknown'}`;
  return reply.redirect('/admin?notice=' + encodeURIComponent(notice));
});

app.post('/admin/maps/pipeline', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const body = req.body as {
    keycrm_status?: string;
    salesdrive_status?: string;
    salesdrive_reason?: string;
  };
  if (body.keycrm_status && body.salesdrive_status) {
    const v = validateStatusMapReason(body.salesdrive_status, body.salesdrive_reason);
    if (!v.ok) {
      void reply.header('Set-Cookie', mapsFlashCookieHeader('reason-required'));
      return reply.redirect('/admin/maps');
    }
    addPipelineMap(tenantId, body.keycrm_status, body.salesdrive_status, v.reason);
    logAdminAction({
      tenantId,
      actorLogin: String((req as AdminReq).accountLogin || ''),
      action: 'maps.pipeline.add',
      detail: `${body.keycrm_status} → ${body.salesdrive_status}`,
    });
  }
  void reply.header('Set-Cookie', mapsFlashCookieHeader('saved'));
  return reply.redirect('/admin/maps');
});

app.post('/admin/maps/pipeline/delete', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const body = req.body as { id?: string };
  if (body.id) {
    deletePipelineMap(tenantId, Number(body.id));
    logAdminAction({
      tenantId,
      actorLogin: String((req as AdminReq).accountLogin || ''),
      action: 'maps.pipeline.delete',
      detail: `id=${body.id}`,
    });
  }
  void reply.header('Set-Cookie', mapsFlashCookieHeader('deleted'));
  return reply.redirect('/admin/maps');
});

app.post('/admin/maps/order', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const body = req.body as {
    keycrm_status?: string;
    salesdrive_status?: string;
    salesdrive_reason?: string;
  };
  if (body.keycrm_status && body.salesdrive_status) {
    const v = validateStatusMapReason(body.salesdrive_status, body.salesdrive_reason);
    if (!v.ok) {
      void reply.header('Set-Cookie', mapsFlashCookieHeader('reason-required'));
      return reply.redirect('/admin/maps');
    }
    addOrderMap(tenantId, body.keycrm_status, body.salesdrive_status, v.reason);
    logAdminAction({
      tenantId,
      actorLogin: String((req as AdminReq).accountLogin || ''),
      action: 'maps.order.add',
      detail: `${body.keycrm_status} → ${body.salesdrive_status}`,
    });
  }
  void reply.header('Set-Cookie', mapsFlashCookieHeader('saved'));
  return reply.redirect('/admin/maps');
});

app.post('/admin/maps/order/delete', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const body = req.body as { id?: string };
  if (body.id) {
    deleteOrderMap(tenantId, Number(body.id));
    logAdminAction({
      tenantId,
      actorLogin: String((req as AdminReq).accountLogin || ''),
      action: 'maps.order.delete',
      detail: `id=${body.id}`,
    });
  }
  void reply.header('Set-Cookie', mapsFlashCookieHeader('deleted'));
  return reply.redirect('/admin/maps');
});

app.post('/admin/maps/reject-lead', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const body = req.body as { keycrm_reason?: string; salesdrive_reason?: string };
  if (body.keycrm_reason && body.salesdrive_reason) {
    addRejectLeadMap(tenantId, body.keycrm_reason, body.salesdrive_reason);
    logAdminAction({
      tenantId,
      actorLogin: String((req as AdminReq).accountLogin || ''),
      action: 'maps.reject_lead.add',
      detail: `${body.keycrm_reason} → ${body.salesdrive_reason}`,
    });
  }
  return reply.redirect('/admin/maps');
});

app.post('/admin/maps/reject-lead/delete', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const body = req.body as { id?: string };
  if (body.id) {
    deleteRejectLeadMap(tenantId, Number(body.id));
    logAdminAction({
      tenantId,
      actorLogin: String((req as AdminReq).accountLogin || ''),
      action: 'maps.reject_lead.delete',
      detail: `id=${body.id}`,
    });
  }
  return reply.redirect('/admin/maps');
});

app.post('/admin/maps/reject-order', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const body = req.body as {
    keycrm_reason?: string;
    salesdrive_status?: string;
    salesdrive_reason?: string;
  };
  if (body.keycrm_reason && body.salesdrive_status && body.salesdrive_reason) {
    addRejectOrderMap(
      tenantId,
      body.keycrm_reason,
      body.salesdrive_status,
      body.salesdrive_reason,
    );
    logAdminAction({
      tenantId,
      actorLogin: String((req as AdminReq).accountLogin || ''),
      action: 'maps.reject_order.add',
      detail: `${body.keycrm_reason} / ${body.salesdrive_status}`,
    });
  }
  return reply.redirect('/admin/maps');
});

app.post('/admin/maps/reject-order/delete', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const body = req.body as { id?: string };
  if (body.id) {
    deleteRejectOrderMap(tenantId, Number(body.id));
    logAdminAction({
      tenantId,
      actorLogin: String((req as AdminReq).accountLogin || ''),
      action: 'maps.reject_order.delete',
      detail: `id=${body.id}`,
    });
  }
  return reply.redirect('/admin/maps');
});

app.post('/admin/products/import', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const r = await withAccount(tenantId, () => runProductImportAction(tenantId));
  logAdminAction({
    tenantId,
    actorLogin: String((req as AdminReq).accountLogin || ''),
    action: 'products.import',
    detail: r.ok
      ? `c=${r.created} u=${r.updated} s=${r.skipped} e=${r.errors}`
      : `error=${r.detail}`,
  });
  if (!r.ok) {
    void reply.header(
      'Set-Cookie',
      productsFlashCookieHeader({ kind: 'error', msg: r.detail }),
    );
    return reply.redirect('/admin/products');
  }
  void reply.header(
    'Set-Cookie',
    productsFlashCookieHeader({
      kind: 'import',
      c: r.created,
      u: r.updated,
      s: r.skipped,
      r: r.removed,
      e: r.errors,
      ...(r.pubUpserted != null
        ? { pu: r.pubUpserted, pe: r.pubErrors ?? 0 }
        : {}),
    }),
  );
  return reply.redirect('/admin/products');
});

app.post('/admin/statuses/refresh', async (req, reply) => {
  const tenantId = accountIdOf(req as AdminReq);
  const r = await withAccount(tenantId, () => runStatusRefresh(tenantId));
  logAdminAction({
    tenantId,
    actorLogin: String((req as AdminReq).accountLogin || ''),
    action: 'statuses.refresh',
    detail: r.ok ? 'ok' : 'error',
  });
  void reply.header(
    'Set-Cookie',
    mapsFlashCookieHeader(r.ok ? 'refreshed' : 'refresh-error'),
  );
  return reply.redirect('/admin/maps');
});

// KeyCRM product import — never run for nexus accounts (isolation).
cron.schedule('15 3 * * *', () => {
  for (const account of listKeycrmAccounts()) {
    runWithAccountAsync(accountToCreds(account), () =>
      runProductImport(account.id, 'cron'),
    ).catch((e) => {
      app.log.error(e, `cron product import failed account=${account.id}`);
    });
  }
});

// KeyCRM has no product-change webhook — poll linked orders every 2m (keycrm only).
cron.schedule('*/2 * * * *', () => {
  for (const account of listKeycrmAccounts()) {
    runWithAccountAsync(accountToCreds(account), () => syncLinkedOrderProducts(account.id))
      .then((r) => {
        if (r.synced > 0) app.log.info({ ...r, accountId: account.id }, 'order products poll');
      })
      .catch((e) => {
        app.log.error(e, `order products poll failed account=${account.id}`);
      });
  }
});

// Nexus fallback poll — once a minute (Nexus API only; cheap).
cron.schedule('* * * * *', () => {
  for (const account of listNexusAccounts()) {
    runWithAccountAsync(accountToCreds(account), async () => {
      const poll = await pollNexusOrdersSince(account.id);
      if (poll.fetched > 0) app.log.info({ ...poll, accountId: account.id }, 'nexus orders poll');
    }).catch((e) => {
      app.log.error(e, `nexus poll failed account=${account.id}`);
    });
  }
});

// TTN SD→Nexus — every 5 min, capped inside syncNexusTtnWriteback (SD list quota).
cron.schedule('*/5 * * * *', () => {
  for (const account of listNexusAccounts()) {
    runWithAccountAsync(accountToCreds(account), async () => {
      const ttn = await syncNexusTtnWriteback(account.id);
      if (ttn.written > 0 || ttn.checked > 0) {
        app.log.info({ ...ttn, accountId: account.id }, 'nexus ttn writeback');
      }
    }).catch((e) => {
      app.log.error(e, `nexus ttn failed account=${account.id}`);
    });
  }
});

// Nexus catalog — nightly ~00:05; fingerprint deltas + description scrape for changes only.
cron.schedule('5 0 * * *', () => {
  for (const account of listNexusAccounts()) {
    runWithAccountAsync(accountToCreds(account), () => syncNexusProductsNightly(account.id))
      .then((r) => app.log.info({ ...r, accountId: account.id }, 'nexus products nightly'))
      .catch((e) => {
        app.log.error(e, `nexus products nightly failed account=${account.id}`);
      });
  }
});

await app.listen({ port: cfg.port, host: cfg.host });
app.log.info(`sirencall-bridge on ${cfg.host}:${cfg.port} dryRun=${cfg.dryRun}`);
