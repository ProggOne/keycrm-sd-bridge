import { initDb, getDb } from '../src/db.ts';

initDb();
const db = getDb();

const events = db
  .prepare(
    `SELECT id, created_at, tenant_id, direction, entity, entity_id, operation, result,
            substr(coalesce(detail,''),1,220) AS detail
     FROM sync_events
     WHERE created_at >= datetime('now', '-24 hours')
     ORDER BY id DESC
     LIMIT 100`,
  )
  .all();

console.log('events_24h', events.length);
for (const e of events) {
  console.log(
    [e.created_at, e.tenant_id, e.direction, e.entity, e.entity_id, e.operation, e.result, e.detail].join(
      '\t',
    ),
  );
}

const links = db
  .prepare(
    `SELECT id, tenant_id, salesdrive_request_id, keycrm_pipeline_card_id, keycrm_order_id, created_at, updated_at
     FROM links
     WHERE created_at >= datetime('now', '-24 hours') OR updated_at >= datetime('now', '-24 hours')
     ORDER BY id DESC
     LIMIT 40`,
  )
  .all();
console.log('\nlinks_24h', links.length);
for (const l of links) console.log(JSON.stringify(l));
