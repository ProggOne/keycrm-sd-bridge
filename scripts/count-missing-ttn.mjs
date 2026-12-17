import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.env.BRIDGE_DB || 'data/bridge.db');
const tot = db.prepare('SELECT COUNT(*) AS c FROM nexus_links WHERE tenant_id = 4').get();
const miss = db
  .prepare(
    `SELECT COUNT(*) AS c FROM nexus_links
     WHERE tenant_id = 4 AND (ttn IS NULL OR TRIM(ttn) = '')`,
  )
  .get();
const sample = db
  .prepare(
    `SELECT sd_order_id, nexus_id, payment_status, updated_at
     FROM nexus_links
     WHERE tenant_id = 4 AND (ttn IS NULL OR TRIM(ttn) = '')
     ORDER BY CAST(sd_order_id AS INTEGER) ASC
     LIMIT 20`,
  )
  .all();
console.log(JSON.stringify({ tot, miss, sample }, null, 2));
