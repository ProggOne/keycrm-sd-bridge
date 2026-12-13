import { initDb, getDb } from '../src/db.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import { mapLeadRejectReason, mapPipelineKcToSdHit } from '../src/services/mapping.ts';

const T = 1;
initDb();
const db = getDb();
const a = db.prepare('SELECT * FROM accounts WHERE id=?').get(T);

console.log('=== maps for Не цільовий / Дорого ===');
console.log('pipeline hit Не цільовий', mapPipelineKcToSdHit(T, 'Не цільовий'));
console.log('pipeline hit Дорого', mapPipelineKcToSdHit(T, 'Дорого'));
console.log('reject lead Не цільовий', mapLeadRejectReason(T, 'Не цільовий'));
console.log('reject lead Дорого', mapLeadRejectReason(T, 'Дорого'));

console.log('\n=== reject_reason_lead rows ===');
for (const r of db.prepare('SELECT * FROM reject_reason_lead WHERE tenant_id=?').all(T)) {
  console.log(r);
}

console.log('\n=== recent reject events ===');
for (const r of db
  .prepare(
    `SELECT datetime(created_at) AS ts, entity_id, operation, result, detail
     FROM events WHERE tenant_id=? AND (operation LIKE '%reject%' OR detail LIKE '%Дорого%'
       OR detail LIKE '%Не цільов%' OR detail LIKE '%Помилк%' OR detail LIKE '%Проблеми%')
     ORDER BY id DESC LIMIT 40`,
  )
  .all(T)) {
  console.log(`${r.ts} | ${r.entity_id} | ${r.operation} | ${r.result} | ${r.detail}`);
}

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
  // Dump SD rejection reason options via a list meta call (same as updateRequest uses).
  const formParam = creds.salesdrive.formId
    ? `formId=${encodeURIComponent(creds.salesdrive.formId)}&`
    : '';
  const url = `${creds.salesdrive.baseUrl}/api/order/list/?${formParam}page=1&limit=1`;
  const res = await fetch(url, {
    headers: {
      'X-Api-Key': creds.salesdrive.apiKey,
      Accept: 'application/json',
    },
  });
  const j = await res.json();
  const opts = j?.meta?.fields?.rejectionReason?.options || j?.meta?.fields?.rejection_reason?.options || [];
  console.log('\n=== SD rejectionReason options ===');
  if (!opts.length) {
    console.log('no options in meta; keys=', Object.keys(j?.meta?.fields || {}));
  }
  for (const o of opts) {
    console.log(`${o.value ?? o.id} => ${o.text ?? o.label ?? o.name}`);
  }

  // Resolve names the bridge would send
  for (const name of ['Помилкове замовлення', 'Проблеми з грошима', 'Дорого']) {
    // poke private resolver via updateRequest dry path — call exported if any
    const { resolveRejectionReasonIdByName } = salesdrive;
    if (typeof resolveRejectionReasonIdByName === 'function') {
      const id = await resolveRejectionReasonIdByName(name);
      console.log(`resolve("${name}") =>`, id);
    }
  }
});
