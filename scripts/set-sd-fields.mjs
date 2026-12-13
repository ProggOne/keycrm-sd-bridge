import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('data/bridge.db');
const upsert = db.prepare(
  `INSERT INTO settings (key, value) VALUES (?, ?)
   ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
);
upsert.run('salesdrive_keycrm_order_field', 'nomerZamovlennaKeyCRM');
upsert.run('salesdrive_keycrm_order_url_field', 'posilannaKeyCRM');
console.log(
  db
    .prepare(`SELECT key, value FROM settings WHERE key LIKE 'salesdrive_keycrm%'`)
    .all(),
);
