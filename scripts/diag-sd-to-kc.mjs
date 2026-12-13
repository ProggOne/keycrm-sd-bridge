import { initDb, getDb } from '../src/db.ts';
initDb();
const db = getDb();

console.log('=== recent salesdrive→* events ===');
for (const r of db
  .prepare(
    `SELECT datetime(created_at) AS ts, direction, entity, entity_id, operation, result,
            substr(detail,1,180) AS detail
     FROM events
     WHERE tenant_id=1 AND (direction LIKE '%salesdrive%' OR operation LIKE 'sd:%')
     ORDER BY id DESC LIMIT 50`,
  )
  .all()) {
  console.log(`${r.ts} | ${r.direction} | ${r.entity}:${r.entity_id} | ${r.operation} | ${r.result} | ${r.detail}`);
}

console.log('\n=== sd→kc reverse map samples (pipeline) ===');
const pipe = db
  .prepare(
    `SELECT salesdrive_status, group_concat(keycrm_status,' | ') AS kc
     FROM status_map_pipeline WHERE tenant_id=1
     GROUP BY salesdrive_status ORDER BY salesdrive_status`,
  )
  .all();
for (const r of pipe) console.log(`SD "${r.salesdrive_status}" ← KC [${r.kc}]`);

console.log('\n=== sd→kc reverse map samples (order) ===');
const ord = db
  .prepare(
    `SELECT salesdrive_status, group_concat(keycrm_status,' | ') AS kc
     FROM status_map_order WHERE tenant_id=1
     GROUP BY salesdrive_status ORDER BY salesdrive_status`,
  )
  .all();
for (const r of ord) console.log(`SD "${r.salesdrive_status}" ← KC [${r.kc}]`);

console.log('\n=== account webhook hint ===');
const a = db.prepare('SELECT id, login, length(webhook_secret) AS sec_len FROM accounts WHERE id=1').get();
console.log(a);

console.log('\n=== last 20 ANY events ===');
for (const r of db
  .prepare(
    `SELECT datetime(created_at) AS ts, direction, entity, entity_id, operation, result,
            substr(detail,1,120) AS detail
     FROM events WHERE tenant_id=1 ORDER BY id DESC LIMIT 20`,
  )
  .all()) {
  console.log(`${r.ts} | ${r.direction} | ${r.operation} | ${r.result} | ${r.detail}`);
}
