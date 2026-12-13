import 'dotenv/config';
import { spawnSync } from 'node:child_process';

const r = spawnSync(
  'pnpm',
  [
    'exec',
    'tsx',
    '-e',
    `
import { initDb, getDb } from './src/db.ts';
import { refreshKeycrmStatusIds } from './src/services/status-catalog.ts';
import { runProductImport } from './src/services/products.ts';

initDb();
const refresh = await refreshKeycrmStatusIds();
console.log('refresh', refresh);
console.log('pipe', getDb().prepare('SELECT keycrm_status, keycrm_status_id FROM status_map_pipeline').all());
console.log('order', getDb().prepare('SELECT keycrm_status, keycrm_status_id FROM status_map_order').all());
const imp = await runProductImport('initial');
console.log('import', imp);
console.log('sample', getDb().prepare('SELECT name, internal_sku, original_sku FROM products ORDER BY id LIMIT 8').all());
`,
  ],
  { stdio: 'inherit', shell: true, env: process.env },
);
process.exit(r.status ?? 1);
