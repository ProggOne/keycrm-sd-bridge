import 'dotenv/config';
import { initDb, getDb } from '../src/db.ts';
import { runProductImport } from '../src/services/products.ts';

initDb();
console.log('import starting…');
const result = await runProductImport('manual');
console.log('import result', JSON.stringify(result));

const summary = getDb()
  .prepare(
    `SELECT COUNT(*) AS total,
            COUNT(price) AS with_price,
            SUM(CASE WHEN price > 0 THEN 1 ELSE 0 END) AS gt0,
            SUM(CASE WHEN salesdrive_synced_at IS NOT NULL THEN 1 ELSE 0 END) AS synced
     FROM products`,
  )
  .get();
console.log('db summary', JSON.stringify(summary));
const sample = getDb()
  .prepare(
    `SELECT internal_sku, name, price FROM products WHERE price > 0 ORDER BY price DESC LIMIT 8`,
  )
  .all();
console.log('top prices', JSON.stringify(sample, null, 2));
