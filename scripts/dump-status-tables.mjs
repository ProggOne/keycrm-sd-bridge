import { initDb, getDb } from '../src/db.ts';
initDb();
const db = getDb();
console.log('=== status_map_pipeline ===');
for (const r of db
  .prepare(
    'SELECT keycrm_status, salesdrive_status, salesdrive_reason FROM status_map_pipeline WHERE tenant_id=1 ORDER BY keycrm_status',
  )
  .all()) {
  console.log(`${r.keycrm_status} => ${r.salesdrive_status}${r.salesdrive_reason ? ' | ' + r.salesdrive_reason : ''}`);
}
console.log('\n=== status_map_order ===');
for (const r of db
  .prepare(
    'SELECT keycrm_status, salesdrive_status, salesdrive_reason FROM status_map_order WHERE tenant_id=1 ORDER BY keycrm_status',
  )
  .all()) {
  console.log(`${r.keycrm_status} => ${r.salesdrive_status}${r.salesdrive_reason ? ' | ' + r.salesdrive_reason : ''}`);
}
console.log('\n=== reject_reason_lead ===');
for (const r of db
  .prepare(
    'SELECT keycrm_reason, salesdrive_reason FROM reject_reason_lead WHERE tenant_id=1 ORDER BY keycrm_reason',
  )
  .all()) {
  console.log(`${r.keycrm_reason} => ${r.salesdrive_reason}`);
}
console.log('\n=== reject_reason_order ===');
for (const r of db
  .prepare(
    'SELECT keycrm_reason, salesdrive_status, salesdrive_reason FROM reject_reason_order WHERE tenant_id=1 ORDER BY keycrm_reason',
  )
  .all()) {
  console.log(`${r.keycrm_reason} => ${r.salesdrive_status} | ${r.salesdrive_reason}`);
}
