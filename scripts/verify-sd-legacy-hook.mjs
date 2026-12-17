/**
 * Prove legacy /hooks/salesdrive?secret=… reaches the handler (not 404),
 * and SD→KC status update works on one linked order/card.
 */
import { initDb, getDb } from '../src/db.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as keycrm from '../src/clients/keycrm.ts';

const T = 1;
const BASE = process.env.BRIDGE_PUBLIC_URL || 'https://sirencall-bridge.sinomarket.com.ua';

initDb();
const a = getDb().prepare('SELECT * FROM accounts WHERE id=?').get(T);
const link = getDb()
  .prepare(
    `SELECT * FROM links WHERE tenant_id=? AND salesdrive_request_id IS NOT NULL
     AND keycrm_order_id IS NOT NULL ORDER BY id DESC LIMIT 1`,
  )
  .get(T);

if (!link) {
  console.log('NO_LINK');
  process.exit(1);
}

const secret = a.webhook_secret;
const sdId = link.salesdrive_request_id;
const orderId = link.keycrm_order_id;

console.log('using link', { sdId, orderId, card: link.keycrm_pipeline_card_id });

// 1) legacy URL must not 404
const probe = await fetch(`${BASE}/hooks/salesdrive?secret=${encodeURIComponent(secret)}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: sdId, statusName: 'Очікування оплати' }),
});
const probeJ = await probe.json().catch(() => ({}));
console.log('legacy hook', probe.status, probeJ);

// 2) read KC order status after
const creds = {
  id: a.id,
  login: a.login,
  keycrm: {
    apiKey: a.keycrm_api_key,
    baseUrl: a.keycrm_base_url,
    appBaseUrl: a.keycrm_app_base_url || '',
  },
  salesdrive: {
    baseUrl: a.salesdrive_base_url,
    apiKey: a.salesdrive_api_key,
    formId: a.salesdrive_form_id,
  },
  webhookSecret: a.webhook_secret,
};

await runWithAccountAsync(creds, async () => {
  const order = await keycrm.getOrder(orderId);
  const st = order?.status?.name || order?.status || order?.status_id;
  console.log('KC order status after', st);
});
