/**
 * Re-ingest NEXUS-MXN4BGRC-3525A5 → SD 595540 and print shipping_method.
 * Run on prod: cd /var/www/sirencall-bridge && npx tsx scripts/verify-nexus-shipping-595540.mjs
 */
import { initDb } from '../src/db.ts';
import { getAccountById, accountToCreds } from '../src/accounts.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as nexus from '../src/clients/nexus.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import { ingestNexusOrder, buildSdPayloadFromNexusOrder } from '../src/services/nexus-sync.ts';

initDb();
const account = getAccountById(4);
if (!account) throw new Error('no account 4');

await runWithAccountAsync(accountToCreds(account), async () => {
  const raw = await nexus.getOrder('NEXUS-MXN4BGRC-3525A5');
  const order = /** @type {any} */ (raw).order || raw;
  const preview = buildSdPayloadFromNexusOrder(order);
  console.log('PREVIEW', {
    shipping_method: preview.shipping_method,
    payment_method: preview.payment_method,
    hasNp: Boolean(preview.novaposhta),
  });
  const r = await ingestNexusOrder(4, order);
  console.log('INGEST', r);
  await new Promise((x) => setTimeout(x, 1500));
  const sd = await salesdrive.getRequest('595540');
  const d = Array.isArray(sd?.ord_delivery_data) ? sd.ord_delivery_data[0] : null;
  console.log('SD', {
    id: sd?.id,
    externalId: sd?.externalId,
    shipping_method: sd?.shipping_method,
    payment_method: sd?.payment_method,
    delivery: d
      ? { provider: d.provider, cityName: d.cityName, branch: d.branch }
      : null,
  });
});
