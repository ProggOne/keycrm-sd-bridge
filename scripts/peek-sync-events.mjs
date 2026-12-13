import { DatabaseSync } from 'node:sqlite';

const id = process.argv[2] || '8746';
const db = new DatabaseSync('data/bridge.db');
const rows = db
  .prepare(
    `SELECT id, direction, entity, entity_id, operation, result, detail, created_at
     FROM sync_events WHERE entity_id = ? OR detail LIKE ? ORDER BY id DESC LIMIT 15`,
  )
  .all(id, `%${id}%`);
console.log(rows);