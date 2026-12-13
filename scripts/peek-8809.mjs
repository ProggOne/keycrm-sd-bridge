import { initDb, getDb } from '../src/db.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as keycrm from '../src/clients/keycrm.ts';
import {
  resolvePipelineStatusId,
  refreshKeycrmStatusIds,
} from '../src/services/status-catalog.ts';

initDb();
const a = getDb().prepare('SELECT * FROM accounts WHERE id=1').get();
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
  await refreshKeycrmStatusIds(1);
  const c = await keycrm.getPipelineCard(8809);
  console.log({ status_id: c.status_id, status: c.status, title: c.title });
  console.log('Не цільовий', resolvePipelineStatusId(1, 'Не цільовий'));
  console.log('Думає', resolvePipelineStatusId(1, 'Думає'));
  const ev = getDb()
    .prepare(
      `SELECT datetime(created_at) AS ts, direction, operation, result, detail
       FROM sync_events
       WHERE tenant_id=1 AND entity_id IN ('8809','588868')
       ORDER BY id`,
    )
    .all();
  for (const e of ev) console.log(e.ts, e.direction, e.operation, e.result, e.detail);
});
