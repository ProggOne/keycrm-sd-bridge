/** One-shot: sync Nexus catalog to SD now (same as nightly cron). */
import { initDb } from '../src/db.ts';
import { getAccountById, accountToCreds } from '../src/accounts.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import { syncNexusProductsNightly } from '../src/services/nexus-sync.ts';

initDb();
const account = getAccountById(4);
if (!account) throw new Error('no account 4');

console.log('start', new Date().toISOString());
const r = await runWithAccountAsync(accountToCreds(account), () =>
  syncNexusProductsNightly(account.id),
);
console.log('done', new Date().toISOString(), r);
