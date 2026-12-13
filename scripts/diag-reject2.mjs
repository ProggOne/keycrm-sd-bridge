import { initDb, getDb } from '../src/db.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import { mapLeadRejectReason, mapPipelineKcToSdHit, mapPipelineSdToKc } from '../src/services/mapping.ts';
import { resolvePipelineStatusNameById, refreshKeycrmStatusIds } from '../src/services/status-catalog.ts';

const T = 1;
initDb();
const db = getDb();
const a = db.prepare('SELECT * FROM accounts WHERE id=?').get(T);

console.log('=== reject_reason_lead ===');
for (const r of db.prepare('SELECT keycrm_reason, salesdrive_reason FROM reject_reason_lead WHERE tenant_id=?').all(T)) {
  console.log(`  ${r.keycrm_reason} => ${r.salesdrive_reason}`);
}

console.log('\n=== all pipeline maps → Нелід ===');
for (const r of db
  .prepare(
    `SELECT keycrm_status, salesdrive_status, salesdrive_reason, keycrm_status_id
     FROM status_map_pipeline WHERE tenant_id=? AND salesdrive_status LIKE '%Нелід%'`,
  )
  .all(T)) {
  console.log(r);
}

console.log('\n=== reverse SD Нелід → KC (mapPipelineSdToKc) ===');
console.log(JSON.stringify(mapPipelineSdToKc(T, 'Невідповідальне скасування (Нелід)')));

console.log('\n=== forward ===');
console.log('Не цільовий', mapPipelineKcToSdHit(T, 'Не цільовий'), 'reject', mapLeadRejectReason(T, 'Не цільовий'));
console.log('Дорого', mapPipelineKcToSdHit(T, 'Дорого'), 'reject', mapLeadRejectReason(T, 'Дорого'));

const creds = {
  id: a.id,
  login: a.login,
  keycrm: { apiKey: a.keycrm_api_key, baseUrl: a.keycrm_base_url, appBaseUrl: a.keycrm_app_base_url || '' },
  salesdrive: { baseUrl: a.salesdrive_base_url, apiKey: a.salesdrive_api_key, formId: a.salesdrive_form_id },
  webhookSecret: a.webhook_secret,
};

await runWithAccountAsync(creds, async () => {
  await refreshKeycrmStatusIds(T);
  console.log('\n=== status id 320 name ===', resolvePipelineStatusNameById(T, '320'));
  console.log('status id 321 name ===', resolvePipelineStatusNameById(T, '321'));

  await salesdrive.listStatuses();
  console.log('\n=== SD rejectionReason options ===');
  for (const [id, text] of salesdrive.getRejectionReasonCache()) {
    console.log(`  ${id} => ${text}`);
  }
  for (const name of ['Помилкове замовлення', 'Проблеми з грошима', 'Дорого', 'Нелід']) {
    console.log(`resolve("${name}") =>`, await salesdrive.resolveRejectionReasonIdByName(name));
  }

  // recent sync_log / event_log table names
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map((x) => x.name);
  console.log('\n=== tables ===', tables.join(', '));
  const eventTable = tables.find((t) => /event|log/i.test(t));
  if (eventTable) {
    const cols = db.prepare(`PRAGMA table_info(${eventTable})`).all().map((c) => c.name);
    console.log('event cols', cols);
    const rows = db
      .prepare(`SELECT * FROM ${eventTable} WHERE tenant_id=? ORDER BY id DESC LIMIT 15`)
      .all(T);
    for (const r of rows) console.log(JSON.stringify(r).slice(0, 250));
  }
});
