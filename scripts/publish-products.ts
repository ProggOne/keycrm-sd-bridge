import 'dotenv/config';
import { initDb, setSetting } from '../src/db.ts';
import { runProductPublish } from '../src/services/products.ts';

initDb();
setSetting('publish_products_to_sd', '1');

const r = await runProductPublish('script');
console.log(r);
if (r.errors) process.exit(1);
