/** Reconcile SD catalog to Nexus: delete orphans, upsert all. */
import { initDb } from '../src/db.ts';
import { getAccountById, accountToCreds } from '../src/accounts.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import { reconcileNexusProductsCatalog } from '../src/services/nexus-sync.ts';

initDb();
const account = getAccountById(4);
if (!account) throw new Error('no account 4');

console.log('reconcile start', new Date().toISOString());
const r = await runWithAccountAsync(accountToCreds(account), () =>
  reconcileNexusProductsCatalog(account.id),
);
console.log('reconcile done', new Date().toISOString(), JSON.stringify(r, null, 2));
