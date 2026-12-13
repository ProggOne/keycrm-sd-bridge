/** Delete ZZZ_ВИДАЛИТИ rows from bridge + SD for tenant 1, then reimport. */
import { initDb, getDb } from '../src/db.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import { runProductImport } from '../src/services/products.ts';
import { runWithAccountAsync } from '../src/account-context.ts';

initDb();
const db = getDb();
const a = db.prepare('SELECT * FROM accounts WHERE id = 1').get();
const creds = {
  id: a.id,
  keycrm: { baseUrl: a.keycrm_base_url, apiKey: a.keycrm_api_key },
  salesdrive: {
    baseUrl: a.salesdrive_base_url,
    apiKey: a.salesdrive_api_key,
    formId: a.salesdrive_form_id,
  },
};

await runWithAccountAsync(creds, async () => {
  const zzz = db
    .prepare(
      `SELECT internal_sku, keycrm_product_id, name FROM products
       WHERE tenant_id = 1 AND (name LIKE 'ZZZ_%' OR original_sku LIKE 'DEL-%')`,
    )
    .all();
  console.log('zzz before', zzz);
  if (zzz.length) {
    try {
      await salesdrive.deleteProducts(zzz.map((z) => z.internal_sku));
    } catch (e) {
      console.error('sd delete', e.message || e);
    }
    for (const z of zzz) {
      db.prepare('DELETE FROM products WHERE tenant_id = 1 AND keycrm_product_id = ?').run(
        z.keycrm_product_id,
      );
    }
  }
  const r = await runProductImport(1, 'manual');
  console.log('import', JSON.stringify(r));
  const left = db
    .prepare(
      `SELECT keycrm_product_id, original_sku, internal_sku, name FROM products
       WHERE tenant_id = 1 AND name LIKE 'ZZZ_%'`,
    )
    .all();
  console.log('zzz after', left);
  const g2 = db
    .prepare(
      `SELECT keycrm_product_id, original_sku, internal_sku, price, name FROM products
       WHERE tenant_id = 1 AND original_sku = 'AS-G2-004'`,
    )
    .all();
  console.log('AS-G2-004', g2);
});
