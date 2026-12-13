import { initDb, getDb } from '../src/db.ts';
initDb();
const rows = getDb()
  .prepare('SELECT key, length(value) AS len, substr(value,1,200) AS preview FROM settings WHERE tenant_id=1 ORDER BY key')
  .all();
for (const r of rows) {
  console.log(`${r.key}\tlen=${r.len}\t${r.preview}`);
}
