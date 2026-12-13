import { initDb, getDb } from '../src/db.ts';
initDb();
const db = getDb();
for (const [label, sql] of [
  ['pipeline', 'SELECT * FROM status_map_pipeline WHERE tenant_id=1 ORDER BY id'],
  ['order', 'SELECT * FROM status_map_order WHERE tenant_id=1 ORDER BY id'],
  ['reject_lead', 'SELECT * FROM reject_reason_lead WHERE tenant_id=1 ORDER BY id'],
  ['reject_order', 'SELECT * FROM reject_reason_order WHERE tenant_id=1 ORDER BY id'],
]) {
  console.log('===', label, '===');
  for (const r of db.prepare(sql).all()) console.log(JSON.stringify(r));
}
