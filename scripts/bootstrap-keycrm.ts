import 'dotenv/config';
import { getDb, initDb } from '../src/db.ts';
import { runProductImport } from '../src/services/products.ts';
import { refreshKeycrmStatusIds } from '../src/services/status-catalog.ts';

initDb();
const refresh = await refreshKeycrmStatusIds();
console.log('refresh', refresh);
console.log(
  'pipe',
  getDb().prepare('SELECT keycrm_status, keycrm_status_id FROM status_map_pipeline').all(),
);
console.log(
  'order',
  getDb().prepare('SELECT keycrm_status, keycrm_status_id FROM status_map_order').all(),
);
const imp = await runProductImport('initial');
console.log('import', imp);
console.log(
  'sample',
  getDb()
    .prepare('SELECT name, internal_sku, original_sku FROM products ORDER BY id LIMIT 8')
    .all(),
);
