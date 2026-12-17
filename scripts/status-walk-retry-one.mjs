/** Retry one pipeline status update that hit SD Stale Object in previous walk. */
import { initDb, getDb } from '../src/db.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as keycrm from '../src/clients/keycrm.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import { resolvePipelineStatusId, refreshKeycrmStatusIds } from '../src/services/status-catalog.ts';

const T = 1;
const BASE = process.env.BRIDGE_PUBLIC_URL || 'https://sirencall-bridge.sinomarket.com.ua';
const cardId = 8803;
const sdId = '588836';

initDb();
const a = getDb().prepare('SELECT * FROM accounts WHERE id=?').get(T);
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await runWithAccountAsync(creds, async () => {
  await refreshKeycrmStatusIds(T);
  const sid = resolvePipelineStatusId(T, 'Консультація');
  console.log('status id', sid);
  await keycrm.updatePipelineCard(cardId, { status_id: sid });
  await sleep(2500);
  const r = await fetch(`${BASE}/hooks/keycrm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      event: 'lead.change_lead_status',
      context: { id: cardId, status_id: sid, pipeline_id: 24 },
    }),
  });
  const j = await r.json();
  console.log('hook', r.status, j);
  await sleep(2000);
  const row = await salesdrive.getRequest(sdId);
  const st = row?.statusId ?? row?.status;
  const name =
    typeof st === 'number' || (typeof st === 'string' && /^\d+$/.test(String(st)))
      ? await salesdrive.resolveStatusNameById(Number(st))
      : st;
  console.log('sd status', name, 'raw', st);
});
