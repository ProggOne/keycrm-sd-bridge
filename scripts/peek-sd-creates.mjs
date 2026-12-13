import { initDb, getDb } from '../src/db.ts';

initDb();
const db = getDb();

const since = process.argv[2] || '2026-12-10T19:30:00';
const rows = db
  .prepare(
    `SELECT created_at, entity_id, operation, result, detail
     FROM sync_events
     WHERE tenant_id=1 AND entity='pipeline' AND direction='keycrm→salesdrive'
       AND created_at >= ?
     ORDER BY id DESC
     LIMIT 50`,
  )
  .all(since);

for (const r of rows) {
  console.log(
    [r.created_at, r.entity_id, r.operation, r.result, String(r.detail || '').slice(0, 140)].join(
      '\t',
    ),
  );
}

const sum = db
  .prepare(
    `SELECT result, COUNT(*) c FROM sync_events
     WHERE tenant_id=1 AND entity='pipeline' AND direction='keycrm→salesdrive'
       AND created_at >= ?
     GROUP BY result`,
  )
  .all(since);
console.log('summary', sum);

const creates = db
  .prepare(
    `SELECT created_at, entity_id, detail FROM sync_events
     WHERE tenant_id=1 AND entity='pipeline' AND direction='keycrm→salesdrive'
       AND created_at >= ? AND (detail LIKE 'created sd%' OR detail LIKE 'create+%')
     ORDER BY id DESC`,
  )
  .all(since);
console.log('creates', creates.length);
for (const c of creates) console.log(c.created_at, c.entity_id, c.detail);
