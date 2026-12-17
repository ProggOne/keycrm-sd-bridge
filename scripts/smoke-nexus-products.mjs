/** Smoke: one page of Nexus products + fingerprint (no full catalog pull). */
import { initDb } from '../src/db.ts';
import { getAccountById, accountToCreds } from '../src/accounts.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import { nexusProductFingerprint } from '../src/services/nexus-sync.ts';
import { tryAccount } from '../src/account-context.ts';

initDb();
const account = getAccountById(4);
if (!account) throw new Error('no account 4');

await runWithAccountAsync(accountToCreds(account), async () => {
  const a = tryAccount();
  const base = a.nexus.baseUrl.replace(/\/$/, '');
  const res = await fetch(`${base}/products?limit=2&offset=0`, {
    headers: {
      Authorization: `Bearer ${a.nexus.apiToken}`,
      Accept: 'application/json',
    },
  });
  const j = await res.json();
  const products = j.products || j.data || [];
  const p = products[0] || {};
  console.log(
    JSON.stringify(
      {
        status: res.status,
        total: j.total,
        pageLen: products.length,
        sku: p.sku,
        hasImage: Boolean(p.image),
        hasUrl: Boolean(p.url),
        fp: nexusProductFingerprint(p),
      },
      null,
      2,
    ),
  );
});
